"""Wait for a previous gateway and start its replacement using the requesting install."""
import json
import os
from pathlib import Path
import subprocess
import sys
import time

# A post-update watcher can run on a bare store Python without site-packages.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from oria_core_cli._subprocess_compat import (
    _WINDOWS_GATEWAY_BREAKAWAY_ENV, pid_exists_stdlib, windows_detach_flags,
    windows_detach_flags_without_breakaway,
)
from oria_core_cli.gateway_launchd_runtime import start_gateway_job

config = json.loads(os.environ.pop("ORIA_GATEWAY_RESTART_CONFIG"))
pid = int(sys.argv[1])
cmd = sys.argv[2:]
_respawn_cwd = config["cwd"]
_respawn_env_overlay = config["env"]
deadline = time.monotonic() + config["timeout"]
while time.monotonic() < deadline:
    # ``os.kill(pid, 0)`` is not a no-op on Windows — use the cross-platform existence check.
    if not pid_exists_stdlib(pid):
        break
    time.sleep(0.2)

# Respawned stdout/stderr go to _spawn_detached's sidecar log: with DEVNULL a gateway killed moments
# after respawn (Job Object teardown when breakaway is denied) left ZERO trace. Best-effort.
_stdio_target = subprocess.DEVNULL
_stdio_fh = None
try:
    from oria_core_constants import get_oria_core_home
    _log_dir = Path(get_oria_core_home()) / "logs"
    _log_dir.mkdir(parents=True, exist_ok=True)
    _stdio_fh = open(_log_dir / "gateway-stdio.log", "ab", buffering=0)
    _stdio_target = _stdio_fh
except Exception:
    pass

# Detach the respawn: POSIX setsid; Windows needs CREATE_BREAKAWAY_FROM_JOB, since the watcher may sit in a job
# object (Electron/Tauri parent) whose teardown would otherwise kill it (_subprocess_compat.windows_detach_flags).
_popen_kwargs = {"stdout": _stdio_target, "stderr": _stdio_target}
# Stable cwd + env overlay (VIRTUAL_ENV/PYTHONPATH/ORIA_CORE_HOME) the windowless interpreter needs; empty on POSIX.
if _respawn_cwd:
    _popen_kwargs["cwd"] = _respawn_cwd
_base_env = {**os.environ, **_respawn_env_overlay}
try:
    if sys.platform == "win32":
        try:
            _popen_kwargs["creationflags"] = windows_detach_flags()
            # Stamp the breakaway state exactly like gateway_windows._spawn_detached so the
            # respawned gateway's exit-diag / lifecycle records show whether it escaped the
            # parent Job Object (a job-teardown kill is otherwise indistinguishable).
            _popen_kwargs["env"] = {**_base_env, _WINDOWS_GATEWAY_BREAKAWAY_ENV: "1"}
            subprocess.Popen(cmd, **_popen_kwargs)
        except OSError:
            # CREATE_BREAKAWAY_FROM_JOB is rejected with ERROR_ACCESS_DENIED when the parent's
            # job object refuses breakaway; retry without it (mirrors _spawn_detached).
            _popen_kwargs["creationflags"] = windows_detach_flags_without_breakaway()
            _popen_kwargs["env"] = {**_base_env, _WINDOWS_GATEWAY_BREAKAWAY_ENV: "0"}
            subprocess.Popen(cmd, **_popen_kwargs)
    elif sys.platform == "darwin" and _stdio_fh and start_gateway_job(
            cmd, env=_base_env, cwd=os.getcwd(), log_path=_log_dir / "gateway-stdio.log"):
        pass  # a launchd job: its LAN access outlives whoever ran this one
    else:
        if _respawn_env_overlay:
            _popen_kwargs["env"] = _base_env
        _popen_kwargs["start_new_session"] = True
        subprocess.Popen(cmd, **_popen_kwargs)
finally:
    if _stdio_fh is not None:
        try:
            _stdio_fh.close()
        except OSError:
            pass

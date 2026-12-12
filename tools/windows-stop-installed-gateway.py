"""Drain the standard gateways started by the Oria install being removed."""
from __future__ import annotations

import os
import sys
from pathlib import Path

import psutil

# The worker is packaged alongside the runtime. Isolated mode strips inherited
# Python import paths before this package-controlled path is added.
runtime_root = Path(__file__).resolve().parent / "oria-engine"
sys.path.insert(0, str(runtime_root / "core"))

from gateway.control_socket import identify_gateway
from gateway.status import write_planned_stop_marker


def installed_gateways():
    python_root = runtime_root / "python"
    executables = {
        (python_root / name).resolve()
        for name in ("oria-engine.exe", "python.exe")
    }
    for process in psutil.process_iter(["exe"]):
        path = process.info["exe"]
        if not path or Path(path).resolve() not in executables or process.pid == os.getpid():
            continue
        try:
            args = process.cmdline()[1:]
        except psutil.NoSuchProcess:
            continue
        if args[:1] == ["-I"]:
            args = args[1:]
        if len(args) >= 2 and args[0] == "-m" and args[1] in {"oria_core_cli.main", "hermes_cli.main"} and any(
            args[index:index + 2] == ["gateway", "run"] for index in range(2, len(args) - 1)
        ):
            yield process


def main():
    pending = list(installed_gateways())
    for process in pending:
        try:
            process_env = process.environ()
            raw_home = process_env.get("ORIA_CORE_HOME") or process_env.get("HERMES_HOME")
        except psutil.NoSuchProcess:
            continue
        home = Path(raw_home) if raw_home else None
        if home is None or not home.is_absolute():
            return 1
        identity = identify_gateway(home, timeout=3)
        if not process.is_running():
            continue
        if identity is None or identity.get("pid") != process.pid:
            return 1
        # A planned-stop request carries PID and start time. A replacement
        # owner in this home cannot consume the old process's request.
        os.environ["ORIA_CORE_HOME"] = str(home)
        os.environ["HERMES_HOME"] = str(home)
        if not write_planned_stop_marker(process.pid) and process.is_running():
            return 1
    _, alive = psutil.wait_procs(pending, timeout=40)
    return 1 if alive or any(installed_gateways()) else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, psutil.Error):
        sys.exit(1)

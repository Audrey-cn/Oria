"""Oria desktop entry point for gateway attachment, private tickets and shutdown."""
from contextlib import suppress
import os
from pathlib import Path
import runpy
import subprocess
import sys

from oria_core_bootstrap import harden_import_path


def _is_oria_gateway_argv(argv: list[str], *, allow_packaged_legacy: bool = False) -> bool:
    from gateway.status import _gateway_command_subcommand
    from gateway.status_inline_source import inline_bootstrap_argv
    from oria_core_state_holders import _python_execution_target

    argv = inline_bootstrap_argv(argv) or argv
    target = _python_execution_target(argv)
    if target is None:
        return False
    kind, entry = target
    allowed_modules = {"oria_core_cli.main"}
    core_dir = Path(__file__).resolve().parent
    allowed_scripts = {
        core_dir / "oria_core_cli" / "main.py",
        Path(sys.executable).parent.resolve() / "oria-core",
    }
    if allow_packaged_legacy:
        allowed_modules.add("hermes_cli.main")
        allowed_scripts.add(core_dir / "hermes_cli" / "main.py")
    if kind == "module":
        if entry not in allowed_modules:
            return False
    else:
        script = Path(entry)
        if not script.is_absolute() or script.resolve() not in allowed_scripts:
            return False
    return _gateway_command_subcommand(
        subprocess.list2cmdline(argv), owned_only=not allow_packaged_legacy
    ) in {"run", "restart"}


def drain_owner():
    from gateway.control_socket import identify_gateway, pause_gateway_for_update
    from gateway.status import _read_json_file, get_process_start_time
    from oria_core_cli.gateway_runtime import discover_gateway_endpoint
    from oria_core_constants import get_process_oria_core_home
    from psutil import Error, NoSuchProcess, Process, TimeoutExpired

    home = get_process_oria_core_home().resolve()
    executable = Path(sys.executable).resolve()
    # Only a dedicated packaged oria-engine binary can own a pre-rename hermes_cli gateway
    # inside an isolated Oria home (never a generic python binary or ~/.hermes).
    allow_packaged_legacy = (
        executable.stem.lower() == "oria-engine" and home.name.casefold() != ".hermes"
    )

    def absent():
        return discover_gateway_endpoint(home, timeout=2).state == "absent"

    def matches_executable_and_argv(process):
        return (
            Path(process.exe()).resolve() == executable
            and _is_oria_gateway_argv(process.cmdline(), allow_packaged_legacy=allow_packaged_legacy)
        )

    owner = identify_gateway(home, timeout=2)
    if owner is None:
        lock = _read_json_file(home / "gateway.lock", bare_pid_ok=True)
        owner = lock
        if not lock or not (lock.get("oria_core_home") or lock.get("hermes_home")):
            owner = _read_json_file(home / "gateway_state.json") or lock
            if lock and owner.get("pid") != lock.get("pid"):
                return False
        if owner is None:
            return absent()
    try:
        pid = owner.get("pid")
        if type(pid) is not int or pid <= 1 or pid in {os.getpid(), os.getppid()}:
            return False
        owner_home = owner.get("oria_core_home", owner.get("hermes_home"))
        if not isinstance(owner_home, str):
            return False
        recorded_home = Path(owner_home)
        if not recorded_home.is_absolute() or recorded_home.resolve() != home:
            return False
        process = Process(pid)
        start_time = get_process_start_time(pid)
        recorded_start = owner.get("start_time")
        if start_time is None or (recorded_start is not None and recorded_start != start_time):
            return False
        if not matches_executable_and_argv(process):
            return False

        pause_gateway_for_update(home, timeout=5)
        with suppress(TimeoutExpired):
            process.wait(timeout=15)
            return absent()

        for force, timeout in ((False, 5), (True, 3)):
            # A fresh Process avoids a cached executable and psutil also guards PID reuse on signal.
            process = Process(pid)
            if get_process_start_time(pid) != start_time or not matches_executable_and_argv(process):
                return False
            if force:
                process.kill()
            else:
                process.terminate()
            with suppress(TimeoutExpired):
                process.wait(timeout=timeout)
                return absent()
        return False
    except NoSuchProcess:
        return absent()
    except (Error, OSError, ValueError, RuntimeError):
        return False


def main():
    harden_import_path()
    if sys.argv[1:2] == ["--drain"]:
        sys.exit(0 if drain_owner() else 1)
    if sys.argv[1:2] == ["--stdio"]:
        del sys.argv[1]
        runpy.run_module("tui_gateway.entry", run_name="__main__")
        return
    from tui_gateway import newcc_gateway_bridge as bridge

    bridge.main()


if __name__ == "__main__":
    main()

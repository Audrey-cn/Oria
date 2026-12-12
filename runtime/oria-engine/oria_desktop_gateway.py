"""Oria desktop entry point for gateway attachment, private tickets and shutdown."""
from pathlib import Path
import runpy
import sys

from oria_core_bootstrap import harden_import_path


def drain_owner():
    from gateway.control_socket import identify_gateway, pause_gateway_for_update
    from oria_core_cli.gateway_runtime import discover_gateway_endpoint
    from oria_core_constants import get_process_oria_core_home
    from psutil import NoSuchProcess, Process

    home = get_process_oria_core_home().resolve()

    def absent():
        return discover_gateway_endpoint(home, timeout=2).state == "absent"

    owner = identify_gateway(home, timeout=2)
    if owner is None:
        return absent()
    try:
        process = Process(owner["pid"])
        if Path(process.exe()).resolve() != Path(sys.executable).resolve():
            return False
        owner_home = owner.get("oria_core_home", owner.get("hermes_home"))
        if not owner_home or Path(owner_home).resolve() != home:
            return False
        pause_gateway_for_update(home, timeout=5)
        process.wait(timeout=35)
    except NoSuchProcess:
        pass
    return absent()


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

"""Private Electron helpers for process identity and graceful daemon handoff."""
from __future__ import annotations

import contextlib
import json
import sys
import time
from pathlib import Path


def process_identity(pid):
    import psutil
    from gateway.status import get_process_start_time

    boot_epoch = None
    with contextlib.suppress(OSError, psutil.Error):
        boot_epoch = int(psutil.boot_time())
    return {"startTime": get_process_start_time(pid), "bootEpoch": boot_epoch}


def coordinate(pid, instance_id, start_time=None, boot_epoch=None):
    from gateway.control_socket import identify_gateway, query_gateway_control
    from oria_core_cli.gateway_runtime import attachable, discover_gateway_endpoint
    from oria_core_constants import get_oria_core_home

    home = Path(get_oria_core_home()).resolve()
    observed = discover_gateway_endpoint(home, timeout=1)
    if observed.state == "absent":
        return "ensure"
    endpoint = observed.endpoint
    if not attachable(observed) or endpoint.pid != pid or endpoint.instance_id != instance_id:
        return "attach"
    if observed.state == "draining":
        return "draining"
    owner = identify_gateway(home, timeout=1)
    if not owner or owner.get("pid") != pid:
        return "attach"
    identity = process_identity(pid)
    if identity["startTime"] != owner.get("start_time") or identity["startTime"] is None:
        return "attach"
    if ((start_time is not None and identity["startTime"] != start_time)
            or (boot_epoch is not None and identity["bootEpoch"] != boot_epoch)):
        return "attach"

    ack = query_gateway_control(home, "pause-for-update", timeout=2,
                                params={"instance_id": instance_id, "pid": pid})
    if not ack or ack.get("pid") != pid or not (ack.get("pausing") or ack.get("already_stopping")):
        return "attach"
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        observed = discover_gateway_endpoint(home, timeout=0.5)
        if observed.state == "absent":
            return "ensure"
        if attachable(observed):
            if observed.endpoint.instance_id != instance_id:
                return "attach"
            if observed.state == "draining":
                return "draining"
        time.sleep(0.15)
    return "draining"


def attach(*, after_drain=False):
    from oria_core_cli.gateway_client import _session_ticket, gateway_ws_target
    from oria_core_cli.gateway_runtime import attachable, discover_gateway_endpoint, ensure_gateway_runtime
    from oria_core_constants import get_oria_core_home

    home = Path(get_oria_core_home()).resolve()
    deadline = time.monotonic() + 3
    while True:
        observed = discover_gateway_endpoint(home, timeout=1)
        if attachable(observed) or not after_drain:
            break
        if observed.state == "absent":
            observed = ensure_gateway_runtime(home, timeout=5, idle_exit=False)
            break
        if time.monotonic() >= deadline:
            break
        time.sleep(0.15)
    if not attachable(observed):
        raise RuntimeError(f"Gateway {observed.state}: {observed.reason_code or 'not_ready'}")
    endpoint = observed.endpoint
    ticket = _session_ticket(home, endpoint, scope="host")
    url, _ = gateway_ws_target(endpoint, ticket)
    return {"ws_url": url, "ticket": ticket, "api_origin": endpoint.api_origin,
            "pid": endpoint.pid, "instance_id": endpoint.instance_id,
            "native_http": "native-http-v1" in endpoint.capabilities}


def record_sidecar(pid, parent_pid):
    import psutil
    from gateway.status import get_process_start_time

    process = psutil.Process(pid)
    if process.ppid() != parent_pid:
        return None
    start = get_process_start_time(pid)
    if start is None or not process.is_running():
        return None
    parent_start = get_process_start_time(parent_pid)
    return {"pid": pid, "startMarker": str(start), "parentPid": parent_pid,
            "parentStartMarker": str(parent_start) if parent_start is not None else None}


def reap_sidecar(entry):
    import psutil
    from gateway.status import get_process_start_time

    try:
        if parent_pid := entry.get("parentPid"):
            parent = psutil.Process(parent_pid) if psutil.pid_exists(parent_pid) else None
            if parent is not None:
                marker = entry.get("parentStartMarker")
                actual = get_process_start_time(parent_pid)
                if not marker or actual is None or str(actual) == marker:
                    return False
        process = psutil.Process(entry["pid"])
        actual = get_process_start_time(process.pid)
        if actual is None:
            return False
        if str(actual) != entry["startMarker"]:
            return True
        # psutil checks the process identity again before sending termination.
        process.terminate()
        try:
            process.wait(timeout=0.5)
        except psutil.TimeoutExpired:
            process.kill()
            process.wait(timeout=0.25)
        return True
    except psutil.NoSuchProcess as exc:
        return exc.pid == entry["pid"]
    except (psutil.AccessDenied, psutil.TimeoutExpired):
        return False


def main():
    from oria_core_bootstrap import harden_import_path

    output = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        harden_import_path()
        command, *args = sys.argv[1:]
        if command == "identity":
            result = process_identity(int(args[0]))
        elif command == "coordinate":
            result = coordinate(int(args[0]), args[1], *json.loads(args[2]))
        elif command == "record-sidecar":
            result = record_sidecar(*map(int, args))
        elif command == "reap-sidecar":
            result = reap_sidecar(json.loads(args[0]))
        elif command in {"attach", "attach-after-drain"}:
            result = attach(after_drain=command == "attach-after-drain")
        else:
            raise ValueError("Unknown desktop daemon operation")
    print(json.dumps(result), file=output, flush=True)


if __name__ == "__main__":
    main()

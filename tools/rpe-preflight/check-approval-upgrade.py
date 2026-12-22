"""Run two installed Hosts on synthetic proposals, with no shared writes."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

from rpe_harness.host_api import HostAPI, TrustedHostAction


def confirm(api, task):
    action = TrustedHostAction("fixture", task["operation_id"], task["generation"], task["digest"])
    return api.confirm_task(task["operation_id"], task["digest"], action)


def seed(api, root, name):
    workspace = root / name
    workspace.mkdir()
    (workspace / "input.json").write_text('{"items":[1,2]}', encoding="utf8")
    raw = "[RPE] pretty input.json out.json"
    draft = {
        "capability": "json.normalize", "constraints": [], "unresolved": [],
        "execution": {"input_path": "input.json", "output_path": "out.json", "style": "pretty"},
        "requirements": [{"text": raw, "quote": raw, "fields": [
            "/capability", "/constraints", "/execution/input_path", "/execution/output_path",
            "/execution/style",
        ]}],
    }
    task = api.start_task({"raw": raw, "draft": draft}, {
        "owner": "fixture", "workspace": str(workspace), "session_id": name,
        "source_ref": "host:user", "host": "test",
    })
    assert task["status"] == "awaiting_confirmation"
    return task


def check_copy(file):
    api = HostAPI(file)
    pending, confirmed = json.load(sys.stdin)
    assert confirm(api, pending)["status"] == "stale"
    result = api.execute_task(confirmed["operation_id"], "fixture",
                              confirmation_id=confirmed["confirmation_id"])
    assert result["status"] == "stale"
    for task in (pending, confirmed):
        cancelled = api.cancel_task(task["operation_id"], task["generation"], owner="fixture")
        assert cancelled["status"] == "cancelled"


def roundtrip(candidate, root):
    old, new = root / "original.sqlite", root / "candidate.sqlite"
    api = HostAPI(old)
    pending = seed(api, root, "pending")
    confirmed = confirm(api, seed(api, root, "approved"))
    assert confirmed["status"] == "confirmed"
    command = [candidate, "-I", "-B"]
    subprocess.run([*command, "-m", "rpe_harness", "snapshot", "--db", old, "--out", new,
                    "--upgrade-copy"], check=True, stdout=subprocess.PIPE, timeout=60)
    subprocess.run([*command, __file__, "--copy", new], check=True, timeout=60,
                   input=json.dumps([pending, confirmed]).encode("ascii"))
    restored = HostAPI(old)
    for task in (pending, confirmed):
        assert restored.show_task(task["operation_id"], "fixture")["status"] == task["status"]
    assert not list(root.rglob("out.json"))
    print("Old approvals blocked and cancellable, original ledger unchanged, no deliveries")


if __name__ == "__main__":
    if sys.argv[1] == "--copy":
        check_copy(Path(sys.argv[2]))
    elif sys.argv[1] == "--original":
        roundtrip(sys.argv[2], Path(sys.argv[3]))
    else:
        # Both Hosts must exit before cleanup. A legacy sqlite connection can
        # retain a Windows file handle until interpreter shutdown.
        with TemporaryDirectory() as directory:
            subprocess.run([sys.executable, "-I", "-B", __file__, "--original",
                            sys.argv[1], Path(directory).resolve()], check=True, timeout=180)

"""Run the bundled RPE CSV contract on an isolated copy of latest.csv."""

import csv
import io
import json
import sys
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

from rpe_harness import __version__
from rpe_harness.host_api import HostAPI, TrustedHostAction


def run_filter(root):
    host = HostAPI(root / "host.sqlite")
    context = {"owner": "demo", "session_id": "ci-retries", "workspace": str(root)}
    raw = (
        "Copy rows where status equals failed from latest.csv to failed.csv, "
        "preserving the original file and row order."
    )
    execution = {
        "input_path": "latest.csv", "output_path": "failed.csv",
        "column": "status", "operator": "equals", "value": "failed",
    }
    fields = ["/capability", "/constraints"] + [f"/execution/{k}" for k in execution]
    draft = {
        "capability": "tabular.filter",
        "constraints": ["preserve_original", "preserve_order"],
        "execution": execution,
        "requirements": [{"text": raw, "quote": raw, "fields": fields}],
        "unresolved": [],
    }
    proposal = host.start_task({"raw": raw, "draft": draft}, context)
    if proposal["status"] != "awaiting_confirmation":
        raise SystemExit("RPE did not produce a reviewable proposal.")

    # Only this isolated test harness simulates the user's approval callback.
    op, digest = proposal["operation_id"], proposal["digest"]
    action = TrustedHostAction(
        context["owner"], op, proposal["generation"], digest, actor="demo-harness"
    )
    receipt = host.confirm_task(op, digest, action)
    if receipt["status"] != "confirmed":
        raise SystemExit("RPE did not confirm the proposal.")
    result = host.execute_task(
        op, context["owner"], confirmation_id=receipt["confirmation_id"]
    )
    if result["status"] != "succeeded" or not result["run"]["verification"]["passed"]:
        raise SystemExit("RPE failed to execute or verify the filter.")
    artifact = result["artifact"]
    if not artifact["published"] or Path(artifact["path"]) != root / "failed.csv":
        raise SystemExit("RPE did not publish the expected file.")
    return artifact


def rows(data):
    return list(csv.reader(io.StringIO(data.decode("utf-8"), newline=""), strict=True))


def verify(source):
    data = source.read_bytes()
    table = rows(data)
    if len(table) != 2001 or table[0] != ["job", "attempt", "status"]:
        raise SystemExit("Expected 2,000 data rows with the header job,attempt,status.")
    if any(len(row) != 3 for row in table):
        raise SystemExit("Expected three columns in every row.")
    expected = [table[0]] + [row for row in table[1:] if row[2] == "failed"]

    with TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        (root / "latest.csv").write_bytes(data)
        artifact = run_filter(root)
        output = (root / "failed.csv").read_bytes()

    delivered = rows(output)
    if delivered != expected:
        raise SystemExit("Delivered rows differ from the independent CSV filter.")
    if (artifact["input_rows"], artifact["output_rows"]) != (len(table) - 1, len(delivered) - 1):
        raise SystemExit("Row counts differ from the RPE receipt.")
    if artifact["input_sha256"] != sha256(data).hexdigest():
        raise SystemExit("RPE processed a different input.")
    digest = sha256(output).hexdigest()
    if digest != artifact["sha256"]:
        raise SystemExit("Delivered bytes differ from the RPE receipt.")
    modified = bytearray(output)
    modified[0] ^= 1
    if sha256(modified).hexdigest() == artifact["sha256"]:
        raise SystemExit("A one-byte change went undetected.")
    return {
        "rpe_version": __version__, "confirmation": "test_harness",
        "input_rows": artifact["input_rows"], "output_rows": artifact["output_rows"],
        "rows_match": True, "sha256": digest, "one_byte_change_detected": True,
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 verify_delivery.py latest.csv")
    try:
        print(json.dumps(verify(Path(sys.argv[1])), separators=(",", ":")))
    except (OSError, ValueError, csv.Error):
        raise SystemExit("Could not read or verify the CSV delivery.") from None

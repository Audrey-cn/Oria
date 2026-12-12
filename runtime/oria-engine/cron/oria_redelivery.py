"""At-most-once redelivery of a cron result whose send failed before transmission.

Only rows proven never sent are re-queued, under a fixed derived key that is
never regenerated, so concurrent requests and later drains cannot double-send.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
from typing import Optional

from oria_core_time import now as _oria_core_now

from cron import delivery_queue

_UNCERTAIN = re.compile(r"partial|timeout|timed out|unknown|unverified|ambiguous", re.I)
# Only native, stable IDs. The send path may resolve a channel name or handle
# differently on a later day. Never reconstruct a recipient from such a label.
_ADDRESS = re.compile(
    r"(?:telegram|discord):-?[0-9]+(?::[0-9]+)?"
    r"|slack:[CGD][A-Z0-9]{8,}(?::[0-9.]+)?"
    r"|feishu:(?:oc|ou|on|chat|open)_[-A-Za-z0-9]+(?::[-A-Za-z0-9_]+)?"
)


def _receipt(conn, key: str) -> Optional[str]:
    row = conn.execute(
        """SELECT status FROM deliveries WHERE execution_id=?
           UNION ALL SELECT terminal_status FROM delivery_tombstones WHERE execution_id=?""",
        (key, key),
    ).fetchone()
    if row is None:
        return None
    status = row[0]
    if status == "delivering":
        return "pending"
    return status if status in ("pending", "delivered", "failed") else "unknown"


def _address(job: dict) -> Optional[str]:
    target = job.get("deliver")
    if not isinstance(target, str) or target.split(":")[0].lower() in {"origin", "all", "local", "broadcast"}:
        return None
    if _ADDRESS.fullmatch(target):
        # Explicit Slack channels may implicitly inherit the conversation's
        # thread. A minimal redelivery snapshot cannot reproduce that context.
        origin = job.get("origin")
        if target.startswith("slack:") and isinstance(origin, dict) and origin.get("thread_id"):
            return None
        return target
    if not re.fullmatch(r"[a-z0-9_-]+", target):
        return None
    from cron.scheduler_delivery import _get_home_target_chat_id, _get_home_target_thread_id
    chat = _get_home_target_chat_id(target)
    if not chat or _get_home_target_thread_id(target):
        return None
    address = f"{target}:{chat}"
    return address if _ADDRESS.fullmatch(address) else None


def _digest(job, run_id, address, output, content):
    source = [job["id"], job.get("name"), run_id, job["deliver"], address, output, content]
    return hashlib.sha256(json.dumps(source, ensure_ascii=False).encode()).hexdigest()


def result_proof(job, run_id, output_file, output, content):
    """Keep only a filename, character range and digest. Never retain the payload."""
    if not content.strip() or not job.get("id") or job.get("execution_id") != run_id:
        return None
    address = _address(job)
    if not address or "MEDIA:" in content or "[[audio_as_voice]]" in content:
        return None
    start = output.rfind(content)
    if start < 0:
        return None
    return json.dumps([Path(output_file).name, start, len(content),
                       _digest(job, run_id, address, output, content)])


def _verified_result(job, row, original_id):
    if row is None or row["status"] != "failed" or row["for_failure"] or not row["result_proof"]:
        return None
    error = row["error"]
    if not error or error != job.get("last_delivery_error") or _UNCERTAIN.search(error):
        return None
    address = _address(job)
    if not address:
        return None
    # Only transport refusals that occurred before a send may be retried.
    if error != f"platform '{address.split(':')[0]}' not configured/enabled" and not re.fullmatch(
        r"failed to load gateway config: [^;\n]+", error
    ):
        return None
    from cron.jobs import _job_output_dir
    try:
        name, start, count, digest = json.loads(row["result_proof"])
        if not re.fullmatch(r"\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.md", name):
            return None
        directory = _job_output_dir(job["id"])
        path = directory / name
        if directory.is_symlink() or path.is_symlink() or not path.is_file():
            return None
        output = path.read_text(encoding="utf-8")
        content = output[start:start+count]
        if not content.strip() or _digest(job, original_id, address, output, content) != digest:
            return None
    except (ValueError, KeyError, TypeError, OSError):
        return None
    # Recreate only the delivery fields, never the current prompt or plan.
    snapshot = {"id": job["id"], "execution_id": original_id, "deliver": address}
    if job.get("name"):
        snapshot["name"] = job["name"]
    return json.dumps(snapshot, ensure_ascii=False), content


def _query(job: dict, requested_id: Optional[str] = None) -> Optional[dict]:
    canonical = job.get("canonical_completions")
    if (not isinstance(canonical, list) or not canonical or job.get("last_status") != "delivery_failed"
            or not delivery_queue.queue_path().is_file()):
        return None
    original_id = canonical[-1]
    if not isinstance(original_id, str) or not original_id or original_id.startswith("oria-redelivery:"):
        return None
    if requested_id is not None and requested_id != original_id:
        return None
    key = "oria-redelivery:" + original_id
    with delivery_queue._transaction() as conn:
        # Serialize the check with concurrent requests, drains and retention.
        conn.execute("BEGIN IMMEDIATE" if requested_id is not None else "BEGIN")
        status = _receipt(conn, key)
        if status:
            if requested_id is not None:
                raise ValueError("Redelivery already requested")
            return {"execution_id": original_id, "state": status}
        row = conn.execute(
            """SELECT status, for_failure, result_proof, error FROM deliveries
               WHERE execution_id=?""", (original_id,),
        ).fetchone()
        verified = _verified_result(job, row, original_id)
        if not verified:
            return None
        if requested_id is None:
            return {"execution_id": original_id, "state": "available"}
        conn.execute(
            """INSERT INTO deliveries
               (execution_id, job_json, content, for_failure, status, created_at)
               VALUES (?, ?, ?, 0, 'pending', ?)""",
            (key, *verified, _oria_core_now().isoformat()),
        )
        return {"execution_id": original_id, "state": "pending"}


def describe_redelivery(job: dict) -> Optional[dict]:
    return _query(job)


def request_redelivery(job: dict, execution_id: str) -> dict:
    result = _query(job, execution_id) if execution_id else None
    if not result:
        raise ValueError("Result unavailable for redelivery")
    return result

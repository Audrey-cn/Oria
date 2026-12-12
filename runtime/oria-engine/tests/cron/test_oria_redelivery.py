"""At-most-once redelivery of unsent pre-send failures (real SQLite queue)."""

from __future__ import annotations

import sqlite3
import json
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock

import pytest


TARGET = "telegram:12345"


def _job(execution_id: str = "exec-1", *, deliver: str = TARGET) -> dict:
    return {
        "id": "job-1",
        "execution_id": execution_id,
        "deliver": deliver,
        "canonical_completions": [execution_id],
        "last_status": "delivery_failed",
        "last_delivery_error": "platform 'telegram' not configured/enabled",
    }


@pytest.fixture(name="redelivery")
def _redelivery(monkeypatch, tmp_path):
    monkeypatch.setattr("cron.delivery_queue.DELIVERY_DB", tmp_path / "deliveries.db")
    import cron.oria_redelivery as redelivery
    from cron import jobs
    with jobs.use_cron_store(tmp_path):
        yield redelivery


def _queue():
    import cron.delivery_queue as queue
    return queue


def _enqueue(run_id, job, content, *, for_failure=False):
    from cron import jobs, oria_redelivery
    text = "Original prompt\n## Response\n\n" + content + "\n"
    path = jobs.save_job_output(job["id"], text)
    proof = oria_redelivery.result_proof(job, run_id, path, text, content)
    return _queue().enqueue(run_id, job, content, for_failure=for_failure, result_proof=proof)


def test_describe_none_when_never_queued_and_state_after_request(redelivery):
    queue = _queue()
    job = _job()
    assert redelivery.describe_redelivery(job) is None
    _enqueue(job["execution_id"], job, "result")
    assert queue.claim_next() is not None
    assert queue._finish(job["execution_id"], error=job["last_delivery_error"])

    assert redelivery.describe_redelivery(job) == {
        "execution_id": "exec-1",
        "state": "available",
    }
    assert redelivery.request_redelivery(job, "exec-1") == {
        "execution_id": "exec-1",
        "state": "pending",
    }
    assert redelivery.describe_redelivery(job) == {
        "execution_id": "exec-1",
        "state": "pending",
    }
    # A second request for the same original is rejected — exactly-once
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")


def test_request_rejects_foreign_or_mismatched_execution_id(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])

    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "other-exec")
    # A different job's execution_id is also rejected against this job
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-2")


def test_request_rejects_job_not_marked_delivery_failed(redelivery):
    queue = _queue()
    job = _job()
    job["last_status"] = "delivery_queued"
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])

    assert redelivery.describe_redelivery(job) is None
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")


def test_original_row_status_and_for_failure_gate(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "result", for_failure=True)
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])

    assert redelivery.describe_redelivery(job) is None
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")


def test_only_definite_pre_send_refusals_are_allowed(redelivery):
    queue = _queue()
    for execution_id, error in [
        ("exec-t", "failed to load gateway config: timed out"),
        ("exec-u", "failed to load gateway config: unknown status"),
        ("exec-p", "failed to load gateway config: partial send"),
        ("exec-x", "connection reset by peer"),
    ]:
        job = _job(execution_id)
        job["last_delivery_error"] = error
        _enqueue(execution_id, job, "result")
        queue.claim_next()
        queue._finish(execution_id, error=error)
        assert redelivery.describe_redelivery(job) is None
        with pytest.raises(ValueError):
            redelivery.request_redelivery(job, execution_id)

    ok = _job("exec-ok")
    ok["last_delivery_error"] = "failed to load gateway config: relay missing"
    _enqueue("exec-ok", ok, "result")
    queue.claim_next()
    queue._finish("exec-ok", error=ok["last_delivery_error"])
    assert redelivery.request_redelivery(ok, "exec-ok") == {
        "execution_id": "exec-ok",
        "state": "pending",
    }


def test_origin_all_and_multi_targets_are_rejected(redelivery):
    queue = _queue()
    for execution_id, target in [
        ("exec-origin", "origin"),
        ("exec-all", "all"),
        ("exec-multi", "telegram:1,telegram:2"),
        ("exec-blank", ""),
    ]:
        job = _job(execution_id, deliver=target)
        _enqueue(execution_id, job, "result")
        queue.claim_next()
        queue._finish(execution_id, error=job["last_delivery_error"])
        assert redelivery.describe_redelivery(job) is None
        with pytest.raises(ValueError):
            redelivery.request_redelivery(job, execution_id)


@pytest.mark.parametrize("target", ["telegram:@club", "telegram:club", "slack:C12345678", "other:team"])
def test_no_mutable_alias_or_implicit_thread(redelivery, target):
    job = _job(deliver=target)
    job["origin"] = {"platform": "slack", "chat_id": "C12345678", "thread_id": "111.22"}
    assert redelivery.result_proof(job, "exec-1", "file.md", "response", "response") is None


def test_platform_home_is_pinned_and_never_falls_back_to_the_origin(redelivery, monkeypatch):
    from cron import scheduler_delivery
    job = _job(deliver="telegram")
    job["origin"] = {"platform": "telegram", "chat_id": "00000"}
    home = Mock(return_value="12345")
    monkeypatch.setattr(scheduler_delivery, "_get_home_target_chat_id", home)
    monkeypatch.setattr(scheduler_delivery, "_get_home_target_thread_id", lambda _: None)
    _enqueue("exec-1", job, "result")
    assert _queue().claim_next() is not None
    _queue()._finish("exec-1", error=job["last_delivery_error"])
    assert redelivery.describe_redelivery(job)["state"] == "available"
    for changed in ("", "67890", "@club"):
        home.return_value = changed
        assert redelivery.describe_redelivery(job) is None
        with pytest.raises(ValueError):
            redelivery.request_redelivery(job, "exec-1")


def test_row_error_must_match_last_delivery_error(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error="failed to load gateway config: relay missing")

    assert redelivery.describe_redelivery(job) is None
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")


def test_empty_content_is_rejected(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])

    assert redelivery.describe_redelivery(job) is None
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")


def test_concurrent_requests_insert_exactly_one_derived_row(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])

    from contextvars import copy_context
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = [
            pool.submit(copy_context().run, _try_request, redelivery, job) for _ in range(16)
        ]
        outcomes = [r.result() for r in results]

    assert sum(1 for ok in outcomes if ok) == 1
    assert redelivery.describe_redelivery(job) == {
        "execution_id": "exec-1",
        "state": "pending",
    }


def _try_request(redelivery, job):
    try:
        redelivery.request_redelivery(job, job["execution_id"])
        return True
    except ValueError:
        return False


def test_derived_row_is_redelivered_once_and_never_twice(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])
    redelivery.request_redelivery(job, "exec-1")

    send = Mock(return_value=None)
    assert queue.drain(send) == 1
    assert queue.drain(send) == 0
    send.assert_called_once_with({"id": "job-1", "execution_id": "exec-1", "deliver": TARGET}, "result", False)
    assert redelivery.describe_redelivery(job) == {
        "execution_id": "exec-1",
        "state": "delivered",
    }


def test_tombstoned_derived_key_still_refuses_resend(redelivery):
    queue = _queue()
    job = _job()
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])
    redelivery.request_redelivery(job, "exec-1")
    queue.drain(Mock(return_value=None))
    with sqlite3.connect(queue.queue_path()) as conn:
        conn.execute("""INSERT INTO delivery_tombstones SELECT execution_id, status, finished_at
                       FROM deliveries WHERE execution_id='oria-redelivery:exec-1'""")
        conn.execute("DELETE FROM deliveries WHERE execution_id='oria-redelivery:exec-1'")

    assert redelivery.describe_redelivery(job) is not None
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")


def test_request_preserves_original_redaction_and_rehydrates_only_verified_text(redelivery):
    queue = _queue()
    job = _job()
    job["extra_field"] = "kept"
    _enqueue(job["execution_id"], job, "result")
    queue.claim_next()
    queue._finish(job["execution_id"], error=job["last_delivery_error"])
    redelivery.request_redelivery(job, "exec-1")

    with sqlite3.connect(queue.queue_path()) as conn:
        conn.row_factory = sqlite3.Row
        original = conn.execute(
            "SELECT job_json, content FROM deliveries WHERE execution_id='exec-1'"
        ).fetchone()
        derived = conn.execute(
            "SELECT job_json, content, for_failure, status FROM deliveries "
            "WHERE execution_id='oria-redelivery:exec-1'"
        ).fetchone()

    assert original["job_json"] == "{}" and original["content"] == ""
    assert json.loads(derived["job_json"]) == {"id": "job-1", "execution_id": "exec-1", "deliver": TARGET}
    assert derived["content"] == "result"
    assert derived["for_failure"] == 0
    assert derived["status"] == "pending"

@pytest.mark.parametrize("change", ["moved", "edited", "recipient", "wrong_job", "newer", "unknown"])
def test_proof_is_bound_to_original_archive_job_and_target(redelivery, change):
    from cron import jobs
    job = _job()
    _enqueue("exec-1", job, "original text")
    q = _queue()
    q.claim_next()
    q._finish("exec-1", error=job["last_delivery_error"])
    file = next(jobs._job_output_dir(job["id"]).glob("*.md"))
    if change == "moved":
        file.unlink()
    if change == "edited":
        file.write_text("different version")
    if change == "recipient":
        job["deliver"] = "telegram:9999"
    if change == "wrong_job":
        job["id"] = "job-2"
    if change == "newer":
        job["canonical_completions"].append("exec-2")
    if change == "unknown":
        with sqlite3.connect(q.queue_path()) as conn:
            conn.execute("UPDATE deliveries SET status='unknown'")
    assert redelivery.describe_redelivery(job) is None
    with pytest.raises(ValueError):
        redelivery.request_redelivery(job, "exec-1")
    assert q.claim_next() is None

"""Regression tests for the cron redelivery API.

Contract under test (router side only; ``cron/oria_redelivery.py`` is mocked):
``GET /api/cron/jobs/{job_id}`` attaches ``redelivery: {execution_id, state} | null`` and
``POST /api/cron/jobs/{job_id}/redeliver`` asks the OWNER store to redeliver the job's
latest execution without ever executing the job.
"""

import inspect
import json
import sqlite3
import sys
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import HTTPException

import oria_core_cli.web_routers.cron as _rt_cron
import oria_core_cli.web_server_cron as _web_server_cron


@pytest.fixture()
def isolated_profiles(tmp_path, monkeypatch):
    """Isolated default home plus one named profile, each with its own cron store."""
    from oria_core_cli import profiles

    default_home = tmp_path / ".oria-core"
    profiles_root = default_home / "profiles"
    worker_home = profiles_root / "worker_alpha"

    for home in (default_home, worker_home):
        (home / "cron").mkdir(parents=True, exist_ok=True)
        (home / "config.yaml").write_text("model: test-model\n", encoding="utf-8")

    monkeypatch.setattr(profiles, "_get_default_oria_core_home", lambda: default_home)
    monkeypatch.setattr(profiles, "_get_profiles_root", lambda: profiles_root)
    return {"default": default_home, "worker_alpha": worker_home}


class _FakeRedeliveryModule:
    """Stand-in for ``cron/oria_redelivery.py``: records what the router hands it, and where."""

    def __init__(self, *, described=None, request_error=None):
        self.described = described
        self.request_error = request_error
        self.describe_calls: list[dict] = []
        self.request_calls: list[dict] = []

    @staticmethod
    def _record(sink, job, execution_id=None):
        from cron import jobs as cron_jobs
        from oria_core_constants import get_oria_core_home

        sink.append({
            "job_id": job.get("id"),
            "profile": job.get("profile"),
            "execution_id": execution_id,
            "home": str(get_oria_core_home()),
            "jobs_file": str(cron_jobs._current_cron_store().jobs_file),
        })

    def describe_redelivery(self, job):
        self._record(self.describe_calls, job)
        if isinstance(self.described, Exception):
            raise self.described
        return self.described

    def request_redelivery(self, job, execution_id):
        self._record(self.request_calls, job, execution_id)
        if self.request_error is not None:
            raise self.request_error
        return {"execution_id": execution_id, "state": "pending"}


def _install_fake(monkeypatch, fake):
    module = types.ModuleType("cron.oria_redelivery")
    module.describe_redelivery = fake.describe_redelivery
    module.request_redelivery = fake.request_redelivery
    monkeypatch.setitem(sys.modules, "cron.oria_redelivery", module)


def _json_request(payload):
    from starlette.requests import Request

    body = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/cron/jobs/redeliver",
            "headers": [(b"content-type", b"application/json")],
        },
        receive,
    )


class _LedgerClock:
    """Pinned ledger clock: each stamp is one second later, so attempt order never races."""

    def __init__(self):
        self.now = datetime(2026, 9, 25, 10, 0, 0, tzinfo=timezone.utc)

    def __call__(self):
        self.now += timedelta(seconds=1)
        return self.now


def _book_attempt(home, job_id, *, success=True):
    """One terminal ledger attempt in the OWNER's executions.db; returns its execution id."""
    from cron import executions

    with _web_server_cron._cron_store_scope(home):
        row = executions.create_execution(job_id, source="scheduler")
        assert executions.finish_execution(row["id"], success=success) is not None
        return row["id"]


def _book_missed(home, job_id):
    """A due-scan ``missed`` note (not an attempt) in the OWNER's executions.db."""
    from cron import executions

    with _web_server_cron._cron_store_scope(home):
        row = executions.record_missed_occurrences(
            job_id, count=2, first_instant=None, detail="machine asleep")
        return row["id"]


def _assert_owner_scope(call, home):
    assert Path(call["home"]).resolve() == Path(home).resolve()
    assert Path(call["jobs_file"]).resolve() == (Path(home) / "cron" / "jobs.json").resolve()


@pytest.fixture()
def env(isolated_profiles, monkeypatch):
    home = isolated_profiles["worker_alpha"]
    job = _web_server_cron._call_cron_for_profile(
        "worker_alpha", "create_job", prompt="deliver the morning brief",
        schedule="every 1h", name="redelivery-job",
    )
    fake = _FakeRedeliveryModule(described={"execution_id": "exec-latest", "state": "available"})
    _install_fake(monkeypatch, fake)
    monkeypatch.setattr("cron.executions._oria_core_now", _LedgerClock())

    def _boom(*args, **kwargs):
        raise AssertionError("redelivery must never execute the job")

    monkeypatch.setattr(_rt_cron, "_fire_cron_job_for_profile", _boom)
    monkeypatch.setattr(_rt_cron, "_forward_cron_fire_to_gateway", _boom)
    return types.SimpleNamespace(home=home, job=job, fake=fake)


# --- GET detail ---------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_get_cron_job_describes_redelivery_inside_owner_store(env):
    detail = await _rt_cron.get_cron_job(env.job["id"], profile="worker_alpha")

    # Only the two contract keys cross the API; the record's other fields stay server-side.
    assert detail["redelivery"] == {"execution_id": "exec-latest", "state": "available"}
    assert detail["id"] == env.job["id"]
    assert detail["profile"] == "worker_alpha"
    assert detail["prompt"] == "deliver the morning brief"

    assert len(env.fake.describe_calls) == 1
    call = env.fake.describe_calls[0]
    assert call["job_id"] == env.job["id"]
    _assert_owner_scope(call, env.home)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("described", "expected"),
    [
        (None, None),
        (RuntimeError("ledger exploded"), None),
        ({"state": "available"}, None),
        ({"execution_id": "   ", "state": "available"}, None),
        ({"execution_id": "exec-1", "state": "surprising"}, {"execution_id": "exec-1", "state": "unknown"}),
        (
            {"execution_id": "exec-1", "state": "delivered", "target": "chat-123"},
            {"execution_id": "exec-1", "state": "delivered"},
        ),
    ],
)
async def test_get_cron_job_normalizes_or_drops_the_descriptor(env, described, expected):
    env.fake.described = described

    detail = await _rt_cron.get_cron_job(env.job["id"], profile="worker_alpha")

    assert detail["id"] == env.job["id"]
    assert detail["redelivery"] == expected


# --- POST redeliver ------------------------------------------------------------------------------


def test_redeliver_route_requires_an_explicit_profile_query():
    param = inspect.signature(_rt_cron.redeliver_cron_job).parameters["profile"]

    assert param.default is inspect.Parameter.empty
    assert param.annotation is str


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", ["", "   "])
async def test_redeliver_rejects_a_blank_profile(env, profile):
    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": "exec-latest"}), profile=profile)

    assert exc.value.status_code == 422
    assert env.fake.request_calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"execution_id": None},
        {"execution_id": 123},
        {"execution_id": "   "},
        b"not json",
    ],
)
async def test_redeliver_requires_a_string_execution_id(env, payload):
    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request(payload), profile="worker_alpha")

    assert exc.value.status_code == 422
    assert env.fake.request_calls == []


@pytest.mark.asyncio
async def test_redeliver_requests_the_latest_execution_in_the_selected_profile(env):
    older = _book_attempt(env.home, env.job["id"])
    latest = _book_attempt(env.home, env.job["id"])
    env.fake.described = {"execution_id": latest, "state": "pending", "target": "chat-123"}

    result = await _rt_cron.redeliver_cron_job(
        env.job["id"], _json_request({"execution_id": latest}), profile="worker_alpha")

    # Normal job + the post-request descriptor; no ledger internals ride along.
    assert result["id"] == env.job["id"]
    assert result["profile"] == "worker_alpha"
    assert result["redelivery"] == {"execution_id": latest, "state": "pending"}
    assert "latest_execution" not in result and "live_execution" not in result and "pid" not in result

    assert len(env.fake.request_calls) == 1
    call = env.fake.request_calls[0]
    assert call["job_id"] == env.job["id"]
    assert call["profile"] == "worker_alpha"
    assert call["execution_id"] == latest
    _assert_owner_scope(call, env.home)

    # Asking for a redelivery did not run the job (the fire path is patched to explode).
    assert result["last_run_at"] is None
    persisted = _web_server_cron._call_cron_for_profile("worker_alpha", "get_job", env.job["id"])
    assert persisted["last_run_at"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("offset", [0, 1])
async def test_redeliver_rejects_an_execution_that_is_not_the_latest(env, offset):
    older = _book_attempt(env.home, env.job["id"])
    _book_attempt(env.home, env.job["id"])
    stale = (older, "exec-never-existed")[offset]

    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": stale}), profile="worker_alpha")

    assert exc.value.status_code == 409
    assert env.fake.request_calls == []
    assert env.fake.describe_calls == []


@pytest.mark.asyncio
async def test_redeliver_rejects_an_execution_of_another_job(env):
    other = _web_server_cron._call_cron_for_profile(
        "worker_alpha", "create_job", prompt="another job", schedule="every 1h")
    _book_attempt(env.home, env.job["id"])
    foreign = _book_attempt(env.home, other["id"])

    # The other job's newest attempt is not this job's latest execution.
    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": foreign}), profile="worker_alpha")

    assert exc.value.status_code == 409
    assert env.fake.request_calls == []


@pytest.mark.asyncio
async def test_redeliver_requires_an_attempt_and_a_job_with_history(env):
    # No ledger row at all: nothing can be proven latest, so nothing is requested.
    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": "exec-latest"}), profile="worker_alpha")

    assert exc.value.status_code == 409
    assert env.fake.request_calls == []


@pytest.mark.asyncio
async def test_missed_note_does_not_hide_the_latest_attempt(env):
    attempt = _book_attempt(env.home, env.job["id"])
    missed = _book_missed(env.home, env.job["id"])

    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": missed}), profile="worker_alpha")
    assert exc.value.status_code == 409
    assert env.fake.request_calls == []

    result = await _rt_cron.redeliver_cron_job(
        env.job["id"], _json_request({"execution_id": attempt}), profile="worker_alpha")

    assert result["id"] == env.job["id"]
    assert [call["execution_id"] for call in env.fake.request_calls] == [attempt]


@pytest.mark.asyncio
async def test_redeliver_never_falls_back_to_the_job_name(env):
    _book_attempt(env.home, env.job["id"])
    assert env.job["name"] == "redelivery-job"

    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            "redelivery-job", _json_request({"execution_id": "exec-latest"}), profile="worker_alpha")

    assert exc.value.status_code == 404
    assert env.fake.request_calls == []


@pytest.mark.asyncio
async def test_redeliver_does_not_search_other_profiles(env):
    _book_attempt(env.home, env.job["id"])

    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": "exec-latest"}), profile="default")

    assert exc.value.status_code == 404
    assert env.fake.request_calls == []


@pytest.mark.asyncio
async def test_redeliver_maps_ineligible_value_error_to_a_sanitized_conflict(env):
    latest = _book_attempt(env.home, env.job["id"])
    env.fake.request_error = ValueError(
        "target chat-123 rejected: token sk-secret at /Users/someone/.oria-core/profiles/worker_alpha")

    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": latest}), profile="worker_alpha")

    assert exc.value.status_code == 409
    assert exc.value.detail == "This execution cannot be redelivered"
    assert len(env.fake.request_calls) == 1


@pytest.mark.asyncio
async def test_redeliver_fails_closed_when_the_ledger_is_unreadable(env, monkeypatch):
    def _unreadable(*args, **kwargs):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr("cron.executions.list_executions", _unreadable)

    with pytest.raises(HTTPException) as exc:
        await _rt_cron.redeliver_cron_job(
            env.job["id"], _json_request({"execution_id": "exec-latest"}), profile="worker_alpha")

    assert exc.value.status_code == 503
    assert env.fake.request_calls == []


@pytest.mark.asyncio
async def test_saved_response_crosses_real_scheduler_queue_and_profile_route_once(isolated_profiles, monkeypatch):
    """Use actual profile stores and gateway queue, with a recording transport."""
    from contextlib import nullcontext
    from unittest.mock import Mock
    from cron import delivery_queue as queue, jobs, scheduler

    profile = "worker_alpha"
    home = isolated_profiles[profile]
    job = _web_server_cron._call_cron_for_profile(
        profile, "create_job", prompt="private instructions", schedule="every 1h",
        name="saved brief", deliver="telegram:12345",
    )
    job_id = job["id"]
    run_id = _book_attempt(home, job_id)
    response = "Friday: check the venue for 36 attendees."
    archive = "Instructions not for delivery.\\n## Response\\n\\n" + response + "\\n"
    fence = types.SimpleNamespace(side_effect_fence=lambda: nullcontext(True), lost=lambda: False)
    with _web_server_cron._cron_store_scope(home):
        delivery = scheduler._RunDelivery({**job, "execution_id": run_id}, True, None)
        scheduler._save_compose_deliver(delivery, fence, response, archive,
                                      adapters=None, loop=None, verbose=False, execution_token=None)
        assert delivery.delivery_attempted
        assert jobs.mark_job_run(job_id, True, status="delivery_queued", execution_id=run_id)
        assert queue.drain(lambda *_: "platform 'telegram' not configured/enabled") == 1
        original = queue.get_status(run_id)
        assert original["content"] == "" and original["job_json"] == "{}"
        assert response not in original["result_proof"]
        before = jobs.get_job(job_id)
        assert before["last_status"] == "delivery_failed"

    detail = await _rt_cron.get_cron_job(job_id, profile=profile)
    assert detail["redelivery"] == {"execution_id": run_id, "state": "available"}
    fire = Mock(side_effect=AssertionError("must not run the model"))
    monkeypatch.setattr(_rt_cron, "_fire_cron_job_for_profile", fire)
    async def resend():
        return await _rt_cron.redeliver_cron_job(
            job_id, _json_request({"execution_id": run_id}), profile=profile
        )
    assert (await resend())["redelivery"] == {"execution_id": run_id, "state": "pending"}
    with pytest.raises(HTTPException) as blocked:
        await resend()
    assert blocked.value.status_code == 409
    with _web_server_cron._cron_store_scope(home):
        send = Mock(return_value=None)
        assert queue.drain(send) == 1
        assert queue.drain(send) == 0
        assert send.call_args.args[1:] == (response, False)
        assert send.call_args.args[0]["deliver"] == "telegram:12345"
        assert "prompt" not in send.call_args.args[0]
        assert jobs.get_job(job_id)["next_run_at"] == before["next_run_at"]
    assert (await _rt_cron.get_cron_job(job_id, profile=profile))["redelivery"]["state"] == "delivered"
    fire.assert_not_called()

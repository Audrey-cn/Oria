"""Creation is either armed normally or durably paused before registration."""
import json

from cron import jobs
from tools import cronjob_tools


def test_paused_creation_is_inert_until_operator_action(tmp_path, monkeypatch, make_cron_provider):
    registered, writes = [], []
    provider = make_cron_provider(register_job=lambda job: registered.append(job["id"]))
    monkeypatch.setattr("cron.scheduler_provider.resolve_cron_scheduler", lambda: provider)
    save = jobs.save_jobs

    def observe(rows):
        writes.append(json.loads(json.dumps(rows)))
        return save(rows)

    monkeypatch.setattr(jobs, "save_jobs", observe)
    with jobs.use_cron_store(tmp_path / "cron"):
        def create(**kwargs):
            return json.loads(cronjob_tools.registry.dispatch("cronjob_manage", {
                "action": "create", "schedule": "every 1h", "prompt": "canary", **kwargs}))

        active = create()
        assert active["success"] and active["job"]["enabled"]
        paused = create(paused=True)
        assert paused["success"], paused
        job_id = paused["job_id"]
        first = next(row for rows in writes for row in rows if row["id"] == job_id)
        assert first["enabled"] is False and first["state"] == "paused"
        assert first["paused_at"] and first["paused_reason"] and first["next_run_at"] is None
        assert registered == [active["job_id"]]
        assert job_id not in {row["id"] for row in jobs.get_due_jobs()}
        assert jobs.claim_job_for_fire(job_id) is False
        resumed = jobs.resume_job(job_id)
        assert resumed["enabled"] and resumed["next_run_at"] and resumed["paused_reason"] is None
        forced = create(paused=True, paused_reason="canary review")
        assert jobs.claim_job_for_fire(forced["job_id"], force=True) is True


def test_invalid_creation_is_rejected_without_writes(tmp_path):
    with jobs.use_cron_store(tmp_path / "cron"):
        for flags in ({"paused": "yes"}, {"paused": None}, {"paused": 1},
                      {"paused_reason": "orphan"}, {"paused": True, "paused_reason": 123}):
            result = json.loads(cronjob_tools.registry.dispatch("cronjob_manage", {
                "action": "create", "schedule": "every 1h", "prompt": "invalid", **flags}))
            assert result["success"] is False, (flags, result)
            assert jobs.load_jobs() == []
        from types import SimpleNamespace
        from oria_core_cli.main import cmd_cron

        args = SimpleNamespace(cron_command="create", schedule="every 1h", prompt="invalid",
                               paused=False, paused_reason="orphan")
        assert cmd_cron(args) == 1
        assert jobs.load_jobs() == []

def test_paused_extra_fire_is_atomic_and_never_reschedules(tmp_path):
    with jobs.use_cron_store(tmp_path):
        job_id = jobs.create_job("digest", "every 60m")["id"]
        assert not jobs.claim_job_for_fire(job_id, keep_paused=True)
        jobs.pause_job(job_id, "operator hold")
        for last_slot, success in [(jobs.get_job(job_id)["next_run_at"], True),
                                   ("2001-03-04T11:22:00+00:00", False)]:
            jobs.update_job(job_id, {"next_run_at": last_slot})
            paused = jobs.get_job(job_id)
            assert not jobs.claim_job_for_fire(job_id, keep_paused=True, force=True)
            assert not jobs.claim_job_for_fire(job_id, keep_paused=True, manual=True)
            claim = jobs.claim_job_for_fire(job_id, keep_paused=True, return_job=True)
            assert claim["enabled"] is False and claim["_scheduled_instant"] is None
            assert not jobs.claim_job_for_fire(job_id, keep_paused=True)
            assert not jobs.claim_job_for_fire(job_id)
            assert jobs.claim_dispatch(job_id)
            assert jobs.mark_job_run(job_id, success, expected_fire_owner=claim["fire_claim"]["by"],
                                     model_unreachable=not success)
            after = jobs.get_job(job_id)
            assert after["last_status"] == ("ok" if success else "error")
            assert not after["fire_claim"]
            for key in ("state", "enabled", "paused_reason", "paused_at", "next_run_at", "repeat"):
                assert after[key] == paused[key], key
        assert jobs.claim_job_for_fire(job_id, force=True)
        assert jobs.get_job(job_id)["enabled"] is True

"""Desktop vault grants must not leak through detached outputs or pre-redaction cuts."""
import json
import os
from types import SimpleNamespace

import pytest

from agent.desktop_vault import bind_vault_host, capture_output_stream, with_vault_execution
from tools.environments.base_output import _VaultOutputCollector
from tools.process_registry import ProcessRegistry
from tools.terminal_tool_background import spawn_background_process, yield_to_background_handler


VALUE = "apricot-cabinet-morning"
KEY = "DESKTOP_FIXTURE_KEY"


@pytest.fixture
def host():
    pending = {}
    calls = []

    def call(method, params):
        if method == "oria.vault.execution":
            return {"env": {KEY: VALUE}}
        if method == "oria.vault.redact":
            return {"output": params["output"]}
        if method == "oria.vault.stream.open":
            stream_id = str(len(calls))
            calls.append(stream_id)
            pending[stream_id] = ""
            return {"streamId": stream_id}
        sid = params["streamId"]
        if method == "oria.vault.stream.close":
            return {"output": pending.pop(sid)}
        assert method == "oria.vault.stream.push"
        text = (pending[sid] + params["text"]).replace(VALUE, f"[REDACTED:{KEY}]")
        prefix_len = max(i for i in range(len(VALUE)) if text.endswith(VALUE[:i]))
        pending[sid] = text[-prefix_len:] if prefix_len else ""
        return {"output": text[:-prefix_len] if prefix_len else text}

    yield call
    assert not pending


def test_foreground_redacts_before_truncation_and_spill(host, tmp_path):
    @with_vault_execution
    def read():
        spill = tmp_path / "spill" / "output.log"
        collector = _VaultOutputCollector(120, spill, capture_output_stream())
        collector.append("x" * 15 + VALUE[:9])
        collector.append(VALUE[9:] + "y" * 130)
        rendered = collector.render()
        assert "apricot" not in rendered and "cabinet" not in rendered
        assert len(rendered) <= 120
        assert collector.close_spill() == str(spill)
        assert VALUE not in spill.read_text()
        assert f"[REDACTED:{KEY}]" in spill.read_text()
        interrupted = _VaultOutputCollector(120, None, capture_output_stream())
        interrupted.append("progress " + VALUE[:9])
        assert interrupted.render(suffix=" [Command interrupted]") == "progress  [Command interrupted]"
        return "{}"

    with bind_vault_host(host):
        read()


@pytest.mark.skipif(os.name == "nt", reason="uses a disposable POSIX subprocess")
def test_local_foreground_child_uses_grant_but_only_exposes_redacted_output(tmp_path, monkeypatch, host):
    from tools.environments.local import LocalEnvironment

    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    env = LocalEnvironment(cwd=str(tmp_path), persistent=False)
    observed = []

    @with_vault_execution
    def execute():
        observed.append(env.execute(
            'test -n "$DESKTOP_FIXTURE_KEY" || exit 42\n'
            'printf "%s" "${DESKTOP_FIXTURE_KEY:0:7}"; sleep 0.05; printf "%s" "${DESKTOP_FIXTURE_KEY:7}"',
            timeout=10, bounded_capture=True,
        ))
        return "{}"

    try:
        with bind_vault_host(host):
            execute()
        assert observed[0]["returncode"] == 0
        assert "[REDACTED:DESKTOP_FIXTURE_KEY]" in observed[0]["output"]
        assert VALUE not in str(observed)
        assert not list((tmp_path / "cache" / "terminal-output").glob("*"))
    finally:
        env.cleanup()


@pytest.mark.skipif(os.name == "nt", reason="uses a disposable POSIX subprocess")
@pytest.mark.parametrize("worker", [False, True])
def test_detached_child_masks_events_receipts_and_worker_logs(tmp_path, monkeypatch, worker, host):
    from tools import process_registry as processes
    from tools import process_registry_results as receipts

    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    registry = ProcessRegistry()
    monkeypatch.setattr(registry, "_scope_argv", lambda session, command, *args: ["/bin/sh", "-c", command])
    monkeypatch.setattr(processes, "worker_output_log", lambda sid: tmp_path / "worker.log" if worker else None)
    monkeypatch.setattr(receipts, "get_oria_core_home", lambda: tmp_path)
    outputs = []
    watched = []
    registry.on_output = lambda _session, text: outputs.append(text)
    original_watch = registry._check_watch_patterns
    def record_watch(session, text):
        watched.append(text)
        original_watch(session, text)
    monkeypatch.setattr(registry, "_check_watch_patterns", record_watch)
    started = []

    @with_vault_execution
    def launch():
        # A value is actually injected. A child without it would exit nonzero.
        job = registry.spawn_local(
            'test -n "$DESKTOP_FIXTURE_KEY" || exit 41\n'
            'printf "ordinary status "; printf "%.7s" "$DESKTOP_FIXTURE_KEY"; sleep 0.2\n'
            'printf "%s" "${DESKTOP_FIXTURE_KEY#???????}" >&2',
            cwd=str(tmp_path), task_id="vault-test",
        )
        job.notify_on_complete = True
        started.append(job)
        return "{}"

    with bind_vault_host(host):
        launch()
    job = started[0]
    assert job._completion_event.wait(10)
    expected = "ordinary status [REDACTED:DESKTOP_FIXTURE_KEY]"
    assert job.exit_code == 0 and job.output_buffer == expected
    assert "".join(outputs) == expected
    assert "".join(watched) == expected
    notice = registry.completion_queue.get_nowait()
    assert notice["type"] == "completion" and notice["output"] == expected
    result = tmp_path / "logs" / "process-results" / (job.id + ".json")
    assert json.loads(result.read_text())["output"] == expected
    if worker:
        assert (tmp_path / "worker.log").read_text() == expected


def test_unsupported_pty_stops_before_spawn_and_foreground_stays_attached(host):
    with bind_vault_host(host):
        assert yield_to_background_handler(command="true", env_type="local", cwd=None,
                                           effective_task_id="t", task_id="t", session_key="t") is None
        result = json.loads(spawn_background_process(
            command="true", env=None, env_type="local", effective_task_id="t", task_id="t",
            session_key="t", workdir=None, cwd="", effective_pty=True, notify_on_complete=False,
            watch_patterns=None, approval_note=None, pty_disabled_reason=None,
        ))
        assert result["exit_code"] == -1 and "session_id" not in result


def test_sandbox_background_output_never_enters_its_poll_log(tmp_path, monkeypatch, host):
    registry = ProcessRegistry()
    launched = []
    env = SimpleNamespace(
        get_temp_dir=lambda: str(tmp_path),
        execute=lambda command, **kwargs: launched.append(command) or {"output": "1", "returncode": 0},
    )
    monkeypatch.setattr(registry, "_track_started", lambda *args: None)
    with bind_vault_host(host):
        job = registry.spawn_via_env(env, "echo test", cwd=str(tmp_path))
    assert job.pid == 1
    assert f"{job.id}.log" in launched[0] and "> /dev/null 2>&1" in launched[0]

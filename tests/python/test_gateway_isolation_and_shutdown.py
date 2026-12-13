"""Regression tests for Desktop's gateway process boundaries."""
import asyncio
import importlib
import json
import os
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, call, patch

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))


@pytest.fixture(autouse=True, scope="module")
def isolated_home(tmp_path_factory):
    root = tmp_path_factory.mktemp("gateway-isolation")
    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setenv("HOME", str(root))
        monkeypatch.setenv("LOCALAPPDATA", str(root))
        monkeypatch.setenv("ORIA_CORE_HOME", str(root / "oria-core"))
        monkeypatch.setenv("ORIA_CORE_RUNTIME_DIR", str(root / "tools"))
        yield


@pytest.mark.parametrize("module", ["hermes_constants", "hermes_cli"])
@pytest.mark.parametrize("native_home", [False, True])
def test_loaded_legacy_runtime_keeps_its_environment(monkeypatch, tmp_path, module, native_home):
    from oria_core_environment import consume_process_environment

    monkeypatch.setitem(sys.modules, module, ModuleType(module))
    legacy = {
        "HERMES_HOME": str(tmp_path / (".hermes" if native_home else "old-oria")),
        "HERMES_GATEWAY_LOCK_DIR": str(tmp_path / "hermes" / "gateway-locks"),
        "HERMES_PROFILE": "work",
        "_HERMES_GATEWAY": "1",
        "NEW_CC_HERMES_RUNTIME_EXTRAS": str(tmp_path / "extras"),
    }
    with patch.dict(os.environ, {**legacy, "ORIA_CORE_PROFILE": "explicit"}, clear=True):
        consume_process_environment(os.environ)
        assert all(os.environ[key] == value for key, value in legacy.items())
        assert os.environ.get("ORIA_CORE_HOME") == (None if native_home else legacy["HERMES_HOME"])
        assert "ORIA_CORE_GATEWAY_LOCK_DIR" not in os.environ
        assert os.environ["ORIA_CORE_PROFILE"] == "explicit"
        if native_home:
            assert "_ORIA_CORE_GATEWAY" not in os.environ
            assert "NEW_CC_ORIA_CORE_RUNTIME_EXTRAS" not in os.environ
        else:
            assert os.environ["_ORIA_CORE_GATEWAY"] == "1"
            assert os.environ["NEW_CC_ORIA_CORE_RUNTIME_EXTRAS"] == legacy["NEW_CC_HERMES_RUNTIME_EXTRAS"]


def test_aliased_legacy_modules_allow_consuming_process_environment(monkeypatch, tmp_path):
    from oria_core_environment import consume_process_environment

    for legacy, canonical in (("hermes_constants", "oria_core_constants"), ("hermes_cli", "oria_core_cli")):
        monkeypatch.setitem(sys.modules, legacy, importlib.import_module(canonical))
    home = str(tmp_path / "old-oria")
    with patch.dict(os.environ, {"HERMES_HOME": home}, clear=True):
        consume_process_environment(os.environ)
        assert dict(os.environ) == {"ORIA_CORE_HOME": home}


@pytest.mark.parametrize("suffix,native", [
    (".hermes/locks", True),
    (".local/state/hermes/gateway-locks", True),
    ("local-app-data/hermes/locks/other", True),
    ("oria/gateway-locks", False),
])
def test_legacy_lock_dir_without_home(tmp_path, suffix, native):
    from oria_core_environment import consume_process_environment

    lock = str(tmp_path / suffix)
    env = {"HERMES_GATEWAY_LOCK_DIR": lock, "LOCALAPPDATA": str(tmp_path / "local-app-data")}
    consume_process_environment(env)
    assert "HERMES_GATEWAY_LOCK_DIR" not in env
    assert env.get("ORIA_CORE_GATEWAY_LOCK_DIR") == (None if native else lock)


def test_preload_stop_path_imports_real_modules(monkeypatch, caplog):
    from gateway import run_bootstrap

    load = Mock(wraps=importlib.import_module)
    monkeypatch.setattr(importlib, "import_module", load)
    run_bootstrap.preload_stop_path_modules()

    assert run_bootstrap.STOP_PATH_MODULES
    assert all(call(name) in load.call_args_list for name in run_bootstrap.STOP_PATH_MODULES)
    assert all(name in sys.modules for name in run_bootstrap.STOP_PATH_MODULES)
    assert not [record for record in caplog.records if "preload" in record.getMessage().lower()]


def test_preload_continues_after_an_import_failure(monkeypatch, caplog):
    from gateway import run_bootstrap

    load = Mock(side_effect=[ImportError("missing dependency"), ModuleType("cron.scheduler")])
    monkeypatch.setattr(importlib, "import_module", load)
    monkeypatch.setattr(run_bootstrap, "STOP_PATH_MODULES", ("cron.jobs", "cron.scheduler"))
    run_bootstrap.preload_stop_path_modules()

    assert load.call_args_list == [call("cron.jobs"), call("cron.scheduler")]
    assert "cron.jobs" in caplog.text


@pytest.mark.parametrize("failing_phase", [
    "_stop_begin_teardown", "_stop_drain_active_work", "settle_gateway_runtime",
    "_stop_finalize_agents_and_adapters", "_stop_release_runtime_state",
    "_stop_quiesce_and_close_session_dbs", "_stop_persist_exit_state",
])
def test_stop_phase_failure_still_releases_waiter(monkeypatch, caplog, failing_phase):
    from gateway import run_runtime, run_shutdown
    from gateway.run import GatewayRunner

    calls = []
    monkeypatch.setattr(run_shutdown, "_effective_watchdog_leash", lambda runner: 30)
    monkeypatch.setattr(run_shutdown, "effective_stop_drain_timeout", lambda runner: 10)

    def run_phase(name):
        calls.append(name)
        if name == failing_phase:
            raise ModuleNotFoundError("module removed during upgrade")

    def stub_phase(target, name):
        async def phase(*args):
            run_phase(name)

        monkeypatch.setattr(target, name, phase)

    for name in ("_stop_begin_teardown", "_stop_drain_active_work",
                 "_stop_finalize_agents_and_adapters", "_stop_release_runtime_state",
                 "_stop_persist_exit_state"):
        stub_phase(GatewayRunner, name)
    stub_phase(run_runtime, "settle_gateway_runtime")
    monkeypatch.setattr(
        GatewayRunner, "_stop_quiesce_and_close_session_dbs",
        lambda *args: run_phase("_stop_quiesce_and_close_session_dbs"),
    )
    monkeypatch.setattr(GatewayRunner, "_shutdown_interrupt_reason", lambda self: "shutdown")
    runner = SimpleNamespace(_restart_drain_timeout=10, _shutdown_event=asyncio.Event(), _stop_task=None)

    async def stop():
        await GatewayRunner.stop(runner)
        await asyncio.wait_for(GatewayRunner.wait_for_shutdown(runner), timeout=1)
        await GatewayRunner.stop(runner)

    asyncio.run(stop())

    assert calls[-4:] == [
        "_stop_finalize_agents_and_adapters", "_stop_release_runtime_state",
        "_stop_quiesce_and_close_session_dbs", "_stop_persist_exit_state",
    ]
    assert runner._shutdown_watchdog_done.is_set()
    assert "module removed during upgrade" in caplog.text


@pytest.mark.parametrize("variable", ["XPC_SERVICE_NAME", "ORIA_CORE_LAUNCHD_LABEL"])
@pytest.mark.parametrize("label,expected", [
    ("app.oria.core.gateway-work", "app.oria.core.gateway-work"),
    ("ai.hermes.gateway", None),
    ("app.oria.core-unrelated", None),
])
def test_only_oria_launchd_labels_are_inherited(variable, label, expected):
    from gateway.restart import launchd_job_label
    from oria_core_cli.stderr_timestamp import _child_launchd_label_env

    env = {variable: label}
    assert launchd_job_label(env) == expected
    assert _child_launchd_label_env(env) == ({"ORIA_CORE_LAUNCHD_LABEL": expected} if expected else {})


def test_fleet_restart_hint_recognizes_oria_launchd_labels(monkeypatch, capsys):
    from oria_core_cli import gateway
    from oria_core_cli.update_cmd_fleet import _warn_incomplete_gateway_fleet_restart

    monkeypatch.setattr(gateway, "is_macos", lambda: False)
    _warn_incomplete_gateway_fleet_restart(["app.oria.core.gateway-work"])
    output = capsys.readouterr().out
    assert "launchctl kickstart" in output
    assert "systemctl" not in output


@pytest.mark.parametrize("assignment,expected", [
    ('oria_core_home="c:/users/john doe/.oria-core"', True),
    ("oria_core_home=c:/users/john doe/.oria-core/", True),
    ("hermes_home=c:/users/john doe/.oria-core", False),
    ("foo=oria_core_home=c:/users/john doe/.oria-core", False),
    ("oria_core_home=c:/users/john doe/.oria-core-work", False),
])
def test_command_line_home_assignment_is_canonical_and_token_bounded(assignment, expected):
    from gateway.status import command_line_names_oria_core_home

    command = f"env {assignment} oria-core gateway run"
    assert command_line_names_oria_core_home(command, "c:/users/john doe/.oria-core") is expected


def test_update_runtime_host_ignores_native_gateway_ancestry():
    from oria_core_cli.update_lock import _is_runtime_host

    assert _is_runtime_host(["python", "-m", "oria_core_cli.main", "gateway", "run"])
    assert not _is_runtime_host(["python", "-m", "hermes_cli.main", "gateway", "run"])


@pytest.fixture
def drain(monkeypatch, tmp_path):
    import psutil
    from gateway import control_socket, status
    from oria_core_cli import gateway_runtime
    import oria_core_constants
    import oria_desktop_gateway

    home = tmp_path.resolve()
    owner = {"pid": 12345, "start_time": 100, "oria_core_home": str(home)}
    process = Mock(spec=psutil.Process, pid=owner["pid"])
    process.exe.return_value = sys.executable
    process.cmdline.return_value = [sys.executable, "-m", "oria_core_cli.main", "gateway", "run"]
    process.wait.side_effect = [psutil.TimeoutExpired(15), psutil.TimeoutExpired(5), 0]
    identify = Mock(return_value=owner)
    pause = Mock()
    start_time = Mock(return_value=owner["start_time"])
    monkeypatch.setattr(oria_core_constants, "get_process_oria_core_home", lambda: home)
    monkeypatch.setattr(psutil, "Process", Mock(return_value=process))
    monkeypatch.setattr(status, "get_process_start_time", start_time)
    monkeypatch.setattr(control_socket, "identify_gateway", identify)
    monkeypatch.setattr(control_socket, "pause_gateway_for_update", pause)
    monkeypatch.setattr(gateway_runtime, "discover_gateway_endpoint", lambda *a, **kw: SimpleNamespace(state="absent"))
    return SimpleNamespace(run=oria_desktop_gateway.drain_owner, home=home, owner=owner,
                           process=process, identify=identify, pause=pause, start_time=start_time)


@pytest.mark.parametrize("record", [None, "gateway.lock", "gateway_state.json"])
def test_drain_escalates_for_verified_owner(drain, record):
    if record:
        drain.identify.return_value = None
        (drain.home / record).write_text(json.dumps(drain.owner), encoding="utf-8")

    assert drain.run()
    drain.pause.assert_called_once_with(drain.home, timeout=5)
    assert drain.process.wait.call_args_list == [call(timeout=15), call(timeout=5), call(timeout=3)]
    drain.process.terminate.assert_called_once_with()
    drain.process.kill.assert_called_once_with()


def test_drain_uses_state_with_a_legacy_pid_only_lock(drain):
    drain.identify.return_value = None
    drain.owner["hermes_home"] = drain.owner.pop("oria_core_home")
    drain.owner.pop("start_time")
    console_script = Path(sys.executable).with_name("oria-core")
    drain.process.cmdline.return_value = [sys.executable, str(console_script), "gateway", "run"]
    (drain.home / "gateway.lock").write_text(str(drain.owner["pid"]), encoding="utf-8")
    (drain.home / "gateway_state.json").write_text(json.dumps(drain.owner), encoding="utf-8")
    drain.process.wait.side_effect = [0]

    assert drain.run()
    drain.process.wait.assert_called_once_with(timeout=15)
    drain.process.terminate.assert_not_called()
    drain.process.kill.assert_not_called()


@pytest.mark.parametrize("foreign", ["exe", "home", "start_time", "cmdline", "argv_payload"])
@pytest.mark.parametrize("socket_online", [True, False])
def test_drain_never_signals_a_foreign_process(drain, foreign, socket_online):
    if foreign == "exe":
        drain.process.exe.return_value = str(drain.home / "foreign-python")
    elif foreign == "home":
        drain.owner["oria_core_home"] = str(drain.home / "another-instance")
    elif foreign == "start_time":
        drain.owner["start_time"] += 1
    elif foreign == "cmdline":
        drain.process.cmdline.return_value = [sys.executable, "-m", "hermes_cli.main", "gateway", "run"]
    else:
        drain.process.cmdline.return_value = [sys.executable, "other.py", "-m", "oria_core_cli.main", "gateway", "run"]
    if not socket_online:
        drain.identify.return_value = None
        (drain.home / "gateway.lock").write_text(json.dumps(drain.owner), encoding="utf-8")

    assert not drain.run()
    drain.pause.assert_not_called()
    drain.process.terminate.assert_not_called()
    drain.process.kill.assert_not_called()


def test_drain_does_not_kill_a_reused_pid(drain):
    drain.start_time.side_effect = lambda pid: 101 if drain.process.terminate.called else 100

    assert not drain.run()
    drain.process.terminate.assert_called_once_with()
    drain.process.kill.assert_not_called()


def test_drain_does_not_kill_after_executable_changes(drain):
    drain.process.exe.side_effect = [sys.executable, sys.executable, str(drain.home / "foreign-python")]

    assert not drain.run()
    drain.process.terminate.assert_called_once_with()
    drain.process.kill.assert_not_called()


def test_drain_stops_packaged_legacy_oria_engine_in_isolated_home(drain, monkeypatch):
    packaged_exe = str((drain.home / "oria-engine").resolve())
    monkeypatch.setattr(sys, "executable", packaged_exe)
    drain.process.exe.return_value = packaged_exe
    drain.process.cmdline.return_value = [packaged_exe, "-m", "hermes_cli.main", "--profile", "default", "gateway", "run"]
    drain.identify.return_value = None
    drain.owner["hermes_home"] = drain.owner.pop("oria_core_home")
    (drain.home / "gateway.lock").write_text(json.dumps(drain.owner), encoding="utf-8")

    assert drain.run()
    drain.process.terminate.assert_called_once_with()
    drain.process.kill.assert_called_once_with()


def test_drain_never_stops_packaged_legacy_oria_engine_targeting_native_hermes(drain, monkeypatch, tmp_path):
    native_home = (tmp_path / ".hermes").resolve()
    native_home.mkdir(exist_ok=True)
    packaged_exe = str((tmp_path / "oria-engine").resolve())
    monkeypatch.setattr(sys, "executable", packaged_exe)
    import oria_core_constants
    monkeypatch.setattr(oria_core_constants, "get_process_oria_core_home", lambda: native_home)
    drain.process.exe.return_value = packaged_exe
    drain.process.cmdline.return_value = [packaged_exe, "-m", "hermes_cli.main", "gateway", "run"]
    drain.owner["hermes_home"] = str(native_home)
    drain.owner.pop("oria_core_home", None)

    assert not drain.run()
    drain.pause.assert_not_called()
    drain.process.terminate.assert_not_called()
    drain.process.kill.assert_not_called()

"""Exercise the embedded Docker backend through its normal environment factory."""
import json
import os
from pathlib import Path
from subprocess import CompletedProcess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))
from tools.environments import shared_desktop as desktop
from tools.terminal_tool_backends import _create_environment


class SharedDesktopBackendTests(unittest.TestCase):
    def setUp(self):
        self.target = Path(self.enterContext(TemporaryDirectory())) / "target.json"
        self.socket = "unix:///var/run/docker.sock"
        self.target.write_text(json.dumps({"host": self.socket, "id": "a" * 64}))
        self.enterContext(patch.dict(os.environ, {
            "ORIA_SHARED_DESKTOP_TARGET": str(self.target),
            "DOCKER_HOST": "ssh://different-daemon",
        }))
        self.enterContext(patch.object(desktop, "find_docker", return_value="docker"))
        self.enterContext(patch.object(desktop, "_egress_proxy_args_for_docker", return_value=([], {}, [])))
        self.enterContext(patch.object(desktop, "_egress_enforce_on_docker", return_value=True))
        self.enterContext(patch.object(desktop.SharedDesktopEnvironment, "init_session"))
        self.capture = self.enterContext(patch.object(desktop, "run_capture"))
        self.capture.return_value = CompletedProcess([], 0, stdout="a" * 64)

    def bot(self, name, **options):
        return _create_environment("docker", "test:latest", "/host/project", 60,
                                   container_config=options, task_id=name)

    def test_two_bots_use_one_managed_container_with_independent_shell_state(self):
        first, second = self.bot("first"), self.bot("second")
        for probe in self.capture.call_args_list:
            argv = probe.args[0]
            self.assertEqual(argv[3:6], ["container", "inspect", "--format"])
            self.assertIn('org.oria.shared-desktop', argv[6])
            self.assertIn('.State.Running', argv[6])
            self.assertEqual(argv[-1], "oria-shared-desktop")
        self.assertNotEqual(first._snapshot_path, second._snapshot_path)
        self.assertEqual(first.cwd, "/workspace")
        with patch.object(desktop, "_popen_bash") as spawn:
            for bot in [first, second]:
                bot._run_bash("pwd")
                self.assertEqual(spawn.call_args.args[0], [
                    "docker", "--host", self.socket, "exec", "a" * 64,
                    "env", "-u", "VNC_PASSWORD", "bash", "-c", "pwd",
                ])
        first.cleanup()
        self.assertEqual(self.capture.call_args.args[0][-5:],
                         ["rm", "-f", "--", first._snapshot_path, first._cwd_file])
        self.capture.return_value.stdout = "b" * 64
        self.target.write_text(json.dumps({"host": self.socket, "id": "b" * 64}))
        second._before_execute()
        self.assertIn("b" * 64, second.exec_prefix())
        second.cleanup()

    def test_stopped_or_unmanaged_desktop_never_allocates_another_container(self):
        self.capture.return_value.stdout = ""
        with self.assertRaisesRegex(desktop.EnvironmentConnectionError, "Reconnect"):
            self.bot("first")
        self.assertEqual(self.capture.call_count, 1)
        self.assertIn("inspect", self.capture.call_args.args[0])

    def test_machine_changes_cannot_reuse_another_targets_cached_shell(self):
        from tools.terminal_scope import reset_terminal_scope, set_terminal_scope
        from tools.terminal_tool import _active_environments, _resolve_container_task_id
        from tools.terminal_tool_lifecycle import get_active_env

        with patch.dict(_active_environments, {}, clear=True):
            for backend, host in [("local", ""), ("ssh", "host-a"), ("ssh", "host-b"), ("docker", "")]:
                token = set_terminal_scope({"TERMINAL_ENV": backend, "TERMINAL_SSH_HOST": host})
                try:
                    self.assertIsNone(get_active_env("conversation"))
                    key = _resolve_container_task_id("conversation")
                    _active_environments[key] = object()
                    self.assertIs(get_active_env("conversation"), _active_environments[key])
                finally:
                    reset_terminal_scope(token)

    def test_rejects_remote_daemon_and_incompatible_network_restrictions(self):
        with self.assertRaisesRegex(desktop.EnvironmentConnectionError, "network restrictions"):
            self.bot("restricted", docker_network=False)
        self.target.write_text(json.dumps({"host": "ssh://remote", "id": "a" * 64}))
        with self.assertRaisesRegex(desktop.EnvironmentConnectionError, "Start the managed"):
            self.bot("remote")
        self.capture.assert_not_called()

    def test_terminal_lazy_and_file_first_paths_reject_cached_native_shell(self):
        from tools import file_tools, terminal_tool
        from tools.terminal_scope import reset_terminal_scope, set_terminal_scope
        from tools.terminal_tool_lifecycle import ensure_task_env

        self.enterContext(patch.dict(terminal_tool._active_environments, {"default": object()}, clear=True))
        self.enterContext(patch.dict(file_tools._file_ops_cache, {}, clear=True))
        self.enterContext(patch.object(terminal_tool, "_start_cleanup_thread"))
        token = set_terminal_scope({"TERMINAL_ENV": "docker"})
        try:
            file_env = file_tools._get_file_ops("default").env
            self.assertIsInstance(file_env, desktop.SharedDesktopEnvironment)
            plan = terminal_tool._plan_execution("pwd", task_id="default", timeout=None,
                                                 background=False, _host_local=False)
            self.assertIs(terminal_tool._acquire_env(plan, "default"), file_env)
            self.assertIs(ensure_task_env("default"), file_env)
            self.target.unlink()
            with self.assertRaises(desktop.EnvironmentConnectionError):
                file_env.exec_prefix()  # Cached streaming clients must also observe Stop.
            file_env.cleanup()
        finally:
            reset_terminal_scope(token)


if __name__ == "__main__":
    unittest.main()

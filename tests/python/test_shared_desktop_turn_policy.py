"""Exercise the embedded stdio gateway's per-turn terminal policy with real profile files."""
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))


class SharedDesktopTurnPolicyTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, {
            "ORIA_CORE_HOME": str(self.home),
            "ORIA_SHARED_DESKTOP_TARGET": str(self.home / "desktop.json"),
            "TERMINAL_ENV": "local",
            "TERMINAL_TIMEOUT": "81",
        }))
        # Import the real handler on a temporary home. The server normally prefetches an
        # update check on import, which is unrelated to selecting a terminal backend.
        with patch("oria_core_cli.banner.prefetch_update_check"):
            from tui_gateway import server
        self.server = server

    def test_single_profile_bot_reads_machine_choice_on_every_turn(self):
        from oria_core_constants import get_oria_core_home_override
        from tools.terminal_scope import get_terminal_scope
        from tools.terminal_tool import _get_env_config

        for backend in ("local", "docker", "ssh", "local"):
            with self.subTest(backend=backend):
                (self.home / "config.yaml").write_text(
                    f"terminal:\n  backend: {backend}\n  ssh_host: example.test\n",
                    encoding="utf-8",
                )
                with self.server._session_profile_runtime_scope({"profile_home": None}):
                    config = _get_env_config()
                    self.assertEqual(config["env_type"], backend)
                    self.assertEqual(config["timeout"], 81)
                    self.assertEqual(config["ssh_host"], "example.test")
                    self.assertIsNone(get_oria_core_home_override())
                    self.assertEqual(os.environ["TERMINAL_ENV"], "local")
                self.assertIsNone(get_terminal_scope())

    def test_routed_bot_reads_its_own_machine_and_settings(self):
        from tools.terminal_tool import _get_env_config

        routed = self.home / "profiles" / "second"
        routed.mkdir(parents=True)
        (self.home / "config.yaml").write_text("terminal:\n  backend: local\n", encoding="utf-8")
        (routed / "config.yaml").write_text(
            "terminal:\n  backend: docker\n  timeout: 19\n", encoding="utf-8",
        )
        with self.server._session_profile_runtime_scope({"profile_home": str(routed)}, hydrate_secrets=False):
            config = _get_env_config()
            self.assertEqual((config["env_type"], config["timeout"]), ("docker", 19))
        with self.server._session_profile_runtime_scope({"profile_home": None}):
            config = _get_env_config()
            self.assertEqual((config["env_type"], config["timeout"]), ("local", 81))

    def test_standalone_single_profile_keeps_existing_bridge(self):
        from tools.terminal_scope import get_terminal_scope

        del os.environ["ORIA_SHARED_DESKTOP_TARGET"]
        with self.server._session_profile_runtime_scope({"profile_home": None}):
            self.assertIsNone(get_terminal_scope())

    def test_unreadable_machine_choice_refuses_the_ambient_local_backend(self):
        from tools.terminal_scope import TerminalPolicyUnavailable, enforce_no_refusal

        (self.home / "config.yaml").write_text("terminal: [\n", encoding="utf-8")
        with self.server._session_profile_runtime_scope({"profile_home": None}):
            with self.assertRaises(TerminalPolicyUnavailable):
                enforce_no_refusal()

    def test_multiplex_launch_uses_frozen_overlay_and_fresh_yaml(self):
        from agent.secret_scope import reset_multiplex_context, set_multiplex_context
        from tools.terminal_tool import _get_env_config
        from tui_gateway import launch_profile_policy

        with patch.object(launch_profile_policy, "_snapshot", None):
            launch_profile_policy.capture_launch_env()
            os.environ["TERMINAL_TIMEOUT"] = "24"
            token = set_multiplex_context(True)
            try:
                for backend in ("ssh", "docker"):
                    (self.home / "config.yaml").write_text(f"terminal:\n  backend: {backend}\n", encoding="utf-8")
                    with self.server._session_profile_runtime_scope({"profile_home": None}):
                        config = _get_env_config()
                        self.assertEqual((config["env_type"], config["timeout"]), (backend, 81))
            finally:
                reset_multiplex_context(token)


if __name__ == "__main__":
    unittest.main()

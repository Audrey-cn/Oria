"""Private discovery must keep checking the original owner during startup."""

from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))
from tui_gateway import newcc_gateway_bridge as bridge


class StartupGrantTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name).resolve()
        self.enterContext(patch("oria_core_constants.get_oria_core_home", return_value=self.home))
        self.discover = self.enterContext(patch("oria_core_cli.gateway_runtime.discover_gateway_endpoint"))
        self.mint = self.enterContext(patch.object(bridge, "_session_ticket", return_value="ticket"))

    def test_busy_owner_can_answer_before_the_outer_helper_deadline(self):
        endpoint = SimpleNamespace(instance_id="same")

        def identify(home, *, timeout):
            self.assertEqual(home, self.home / "profiles" / "work")
            self.assertLess(timeout, 10)
            return SimpleNamespace(state="ready" if timeout >= 3 else "inaccessible", endpoint=endpoint)

        self.discover.side_effect = identify
        self.assertEqual(bridge.http_ticket("same", "work"), "ticket")
        self.mint.assert_called_once_with(self.home / "profiles" / "work", endpoint, purpose="native-http")

    def test_never_accepts_an_uncertain_or_changed_owner(self):
        for state in ("inaccessible", "starting", "ready"):
            self.discover.return_value = SimpleNamespace(state=state, endpoint=SimpleNamespace(instance_id="different"))
            with self.assertRaises(RuntimeError):
                bridge.http_ticket("same", "work")
        self.mint.assert_not_called()


if __name__ == "__main__":
    unittest.main()

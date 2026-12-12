"""Canonical DM identity probes, runnable without pytest or inference."""

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from oria_core_state import SessionDB
from tools import bot_mode_dm, bot_mode_probe


class CanonicalDMTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        env = patch.dict(os.environ, ORIA_CORE_HOME=str(self.home))
        env.start()
        self.addCleanup(env.stop)
        (self.home / "profile.yaml").write_text("ui_meta:\n  oria-core-bots:\n    shape: cloud\n")
        bot_mode_probe._reset_cache_for_tests()
        self.addCleanup(bot_mode_probe._reset_cache_for_tests)
        self.db = SessionDB(self.home / "state.db")
        self.addCleanup(self.db.close)
        self.db.create_session("root", "cli")
        self.db.set_session_title("root", "Bot Chat")
        self.db.create_session("tip", "cli", parent_session_id="root")
        self.db.set_session_title("tip", "Renamed canonical continuation")
        with self.db._lock:
            self.db._conn.execute("UPDATE sessions SET ended_at=1, end_reason='compression' WHERE id='root'")
        self.agent = SimpleNamespace(_session_db=self.db, session_id="tip", _bot_mode_protocol=True,
                                     _session_title_hint="Renamed canonical continuation", tools=[], valid_tool_names=set())

    def test_renamed_canonical_tip_gets_dispatchable_dm_tool_after_reopen(self):
        self.db.close()
        self.db = SessionDB(self.home / "state.db")
        self.addCleanup(self.db.close)
        self.agent._session_db = self.db
        self.assertEqual(self.db.get_compression_tip("root"), "tip")
        import tui_gateway.server as server
        canonical = server._canonical_session_row(self.db, self.home)
        self.assertEqual(canonical["resolved_id"], self.agent.session_id)
        self.assertTrue(bot_mode_dm.message_agent_authorized(self.agent))
        self.assertTrue(bot_mode_dm.ensure_message_agent_tool(self.agent))
        self.assertIn("message_agent", self.agent.valid_tool_names)

    def test_ordinary_child_and_unrelated_session_remain_denied(self):
        self.db.create_session("other", "cli")
        self.db.set_session_title("other", "Ordinary")
        self.agent.session_id = "other"
        self.agent._session_title_hint = "Ordinary"
        self.assertFalse(bot_mode_dm.message_agent_authorized(self.agent))
        self.db.create_session("branch", "tool", parent_session_id="root")
        self.agent.session_id = "branch"
        self.assertFalse(bot_mode_dm.message_agent_authorized(self.agent))

    def test_protocol_disabled_remains_denied(self):
        self.agent._bot_mode_protocol = False
        self.assertFalse(bot_mode_dm.message_agent_authorized(self.agent))

    def test_archived_registry_and_unmanaged_home_remain_denied(self):
        with self.db._lock:
            self.db._conn.execute("UPDATE sessions SET archived=1 WHERE id='root'")
        self.assertFalse(bot_mode_dm.message_agent_authorized(self.agent))
        with self.db._lock:
            self.db._conn.execute("UPDATE sessions SET archived=0 WHERE id='root'")
        (self.home / "profile.yaml").unlink()
        bot_mode_probe._reset_cache_for_tests()
        self.assertFalse(bot_mode_dm.message_agent_authorized(self.agent))


if __name__ == "__main__":
    unittest.main(verbosity=2)

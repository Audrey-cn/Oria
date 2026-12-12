"""Exact, bounded durable-history paging over tool calls and compression lineage.

These use the real SQLite store and gateway projection. The canonical full
reader is the oracle; supported bounded reads must succeed with it disabled.
Run with the bundled Python and ``-m unittest discover -s tests/tui_gateway
-p test_bounded_history_window.py`` from the Hermes runtime directory.
"""

from __future__ import annotations

import importlib
from contextlib import contextmanager
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch


class BoundedHistoryWindowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.import_home = tempfile.TemporaryDirectory(prefix="hermes-bounded-import-")
        cls.addClassCleanup(cls.import_home.cleanup)
        with (
            patch.dict(os.environ, {"ORIA_CORE_HOME": cls.import_home.name,
                                    "ORIA_CORE_TEST_ISOLATION": cls.import_home.name}),
            patch.object(sys, "stdout", sys.stdout),
            patch.object(threading.Thread, "start", lambda _thread: None),
        ):
            cls.SessionDB = importlib.import_module("oria_core_state").SessionDB
            cls.server = importlib.import_module("tui_gateway.server")

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="hermes-bounded-history-")
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.db = self.SessionDB(db_path=self.home / "state.db")
        self.addCleanup(self.db.close)
        self.db.create_session("s", source="tui")
        self.clock = 1_000

    def append(self, sid, role, content=None, **kwargs):
        self.clock += 1
        return self.db.append_message(sid, role, content, timestamp=self.clock, **kwargs)

    @staticmethod
    def call(call_id, name, args):
        return {"id": call_id, "type": "function", "function": {
            "name": name, "arguments": json.dumps(args)}}

    def canonical(self, sid="s"):
        return self.db.get_messages_as_conversation(
            sid, include_ancestors=True, include_row_ids=True)

    def test_reopened_network_continuation_keeps_prefix_and_terminal_address(self):
        from agent.conversation_loop import _LENGTH_CONTINUATION_NETWORK_STUB

        self.append("s", "user", "prepare advice")
        self.append("s", "assistant", "已写入。\n\n1. 测试用", finish_reason="length")
        self.append("s", "user", _LENGTH_CONTINUATION_NETWORK_STUB)
        self.append("s", "assistant", "1. 测试用例应覆盖", finish_reason="length")
        self.append("s", "user", _LENGTH_CONTINUATION_NETWORK_STUB)
        self.append("s", "assistant", "测试用例应覆盖异常输入。", finish_reason="stop",
                    reasoning_content="terminal detail")
        self.append("s", "user", "next request")
        self.append("s", "assistant", "next answer")
        rows = self.canonical()
        original = [dict(row) for row in rows]
        projected = self.server._history_to_messages(rows, profile_home=self.home)
        self.assertEqual(rows, original)
        self.assertEqual([m["text"] for m in projected],
                         ["prepare advice", "已写入。\n\n1. 测试用例应覆盖异常输入。", "next request", "next answer"])
        self.assertEqual(projected[1]["row_id"], rows[5]["_row_id"])
        self.assertEqual(projected[1]["reasoning_content"], "terminal detail")
        self.assert_pages_equal(limits=(2, 4, 8), bounded=False)
        self.assertEqual(self.canonical(), original)

    def test_all_saved_network_nudges_reopen_as_one_answer(self):
        from agent.conversation_loop import _NETWORK_CONTINUATION_MARKERS

        for text in _NETWORK_CONTINUATION_MARKERS:
            with self.subTest(nudge=text):
                history = [
                    {"role": "assistant", "content": "draft", "finish_reason": "length"},
                    {"role": "user", "content": text},
                    {"role": "assistant", "content": "answer", "finish_reason": "stop"},
                ]
                self.assertEqual([m["text"] for m in self.server._history_to_messages(history)],
                                 ["draft\nanswer"])

    def test_only_exact_network_marker_can_join_adjacent_visible_fragments(self):
        from agent.conversation_loop import _LENGTH_CONTINUATION_NETWORK_STUB

        previous = {"role": "assistant", "content": "draft", "finish_reason": "length"}
        marker = {"role": "user", "content": _LENGTH_CONTINUATION_NETWORK_STUB}
        last = {"role": "assistant", "content": "answer", "finish_reason": "stop"}
        for history in (
            [previous, {"role": "user", "content": "[System: unrelated]"}, last],
            [previous, {"role": "user", "content": "next"}, last],
            [dict(previous, finish_reason="stop"), marker, last],
            [previous, marker, {"role": "tool", "content": "ok"}, last],
            [previous, marker, dict(last, tool_calls=[{"id": "a"}])],
        ):
            messages = self.server._history_to_messages(history)
            self.assertEqual([m["text"] for m in messages if m["role"] == "assistant"], ["draft", "answer"])
        for history, visible in (([previous, marker], "draft"),
                                 ([dict(previous, display_kind="hidden"), marker, last], "answer"),
                                 ([previous, marker, dict(last, display_kind="hidden")], "draft")):
            self.assertEqual([m["text"] for m in self.server._history_to_messages(history)], [visible])

    def response(self, params, *, sid="s", history=None, canonical=False):
        return self.server.durable_history_response(
            "history-request", params, db=None if canonical else self.db,
            row_session=None if canonical else sid, profile_home=self.home,
            history=history)

    def assert_pages_equal(self, sid="s", *, limits=(1, 2, 3, 4, 5, 7, 10, 100),
                           bounded=True):
        history = self.canonical(sid)
        for limit in limits:
            before = None
            visited = set()
            with self.subTest(sid=sid, limit=limit):
                for _ in range(len(history) + 2):
                    params = {"page_limit": limit}
                    if before is not None:
                        params["before_row_id"] = before
                    expected = self.response(params, history=history, canonical=True)
                    if bounded and "error" not in expected:
                        with patch.object(self.db, "get_messages_as_conversation",
                                          side_effect=AssertionError("full history fallback")):
                            actual = self.response(params, sid=sid)
                    else:
                        actual = self.response(params, sid=sid)
                    self.assertEqual(actual, expected)
                    if "error" in expected:
                        self.assertEqual(expected["error"]["code"], 4008)
                        break
                    self.assertEqual(actual["result"]["count"], len(history))
                    before = actual["result"]["previous_cursor"]
                    if before is None:
                        break
                    self.assertNotIn(before, visited, "page cursor must make progress")
                    visited.add(before)
                else:
                    self.fail("history pagination did not terminate")
        return history

    def seed_tools(self, sid="s"):
        self.append(sid, "system", "You are a careful assistant.")
        self.append(sid, "user", "write the first file")
        self.append(sid, "assistant", "", tool_calls=[self.call(
            "shared", "write_file", {"path": "notes/first.txt", "content": "first line\n"})])
        self.append(sid, "tool", {"success": True, "bytes": 11}, tool_call_id="shared")
        self.append(sid, "assistant", "First file is ready.")
        self.append(sid, "user", "patch the second file")
        self.append(sid, "assistant", "", display_kind="hidden", tool_calls=[self.call(
            "shared", "patch", {"path": "notes/second.txt", "old_string": "before",
                                  "new_string": "after"})])
        self.append(sid, "tool", "diff: before -> after", tool_call_id="shared")
        self.append(sid, "assistant", "Second file is patched.")
        self.append(sid, "user", "look up the issue")
        self.append(sid, "assistant", "Checking the tracker.", tool_calls=[self.call(
            "bridge", "tool_call", {"name": "mcp__github__search_issues",
                                    "arguments": {"query": "bounded history"}})])
        self.append(sid, "tool", ["arbitrary", {"result": "payload"}], tool_call_id="bridge")
        self.append(sid, "assistant", "Found the issue.")

    def test_tools_require_new_bounded_reader_and_keep_plain_reader_conservative(self):
        self.append("s", "user", "create greeting")
        self.append("s", "assistant", "", tool_calls=[
            self.call("write-1", "write_file", {"path": "hello.txt", "content": "hello"})])
        self.append("s", "tool", "written", tool_call_id="write-1")
        self.append("s", "assistant", "Created greeting.")
        self.assertIsNone(self.db.get_plain_conversation_window("s", 100, None))
        self.assertIsNotNone(self.db.get_bounded_conversation_window("s", 100, None))

    def test_all_tool_pages_match_canonical_projection_and_literal_tool_fields(self):
        self.seed_tools()
        self.assertIsNotNone(self.db.get_bounded_conversation_window("s", 100, None))
        history = self.assert_pages_equal()
        projected = self.server._history_to_messages(history, profile_home=self.home)
        tools = [row for row in projected if row["role"] == "tool"]
        self.assertEqual([row["name"] for row in tools], ["write_file", "patch", "tool_call"])
        self.assertEqual(tools[0]["args"], {"path": "notes/first.txt", "content": "first line\n"})
        self.assertEqual(tools[0]["content"], {"success": True, "bytes": 11})
        self.assertEqual(tools[0]["context"], "notes/first.txt")
        self.assertEqual(tools[1]["args"], {"path": "notes/second.txt", "old_string": "before",
                                            "new_string": "after"})
        self.assertEqual(tools[1]["content"], "diff: before -> after")
        self.assertEqual(tools[1]["context"], "notes/second.txt")
        self.assertEqual(tools[2]["args"], {"name": "mcp__github__search_issues",
                                            "arguments": {"query": "bounded history"}})
        self.assertNotIn("content", tools[2])
        self.assertEqual(tools[2]["context"], "GitHub · search issues")
        self.assertEqual(tools[2]["result"], ["arbitrary", {"result": "payload"}])
        self.assertEqual(tools[2]["labels"], [{"kind": "mcp", "app": "GitHub",
            "action": "search issues", "emoji": "🔌", "text": "GitHub · search issues",
            "name": "mcp__github__search_issues", "preview": "bounded history"}])

    def test_tool_id_is_inherited_across_users_then_shadowed_by_latest_owner(self):
        self.append("s", "user", "start inherited call")
        self.append("s", "assistant", "", tool_calls=[self.call(
            "repeat", "write_file", {"path": "ancestor.txt", "content": "original"})])
        self.append("s", "tool", "first write", tool_call_id="repeat")
        self.append("s", "assistant", "Original owner completed.")
        self.append("s", "user", "consume inherited call id")
        self.append("s", "tool", "inherited write result", tool_call_id="repeat")
        self.append("s", "assistant", "", tool_calls=[self.call(
            "repeat", "patch", {"path": "shadowed.txt", "old_string": "old", "new_string": "new"})])
        self.append("s", "tool", "shadowed patch result", tool_call_id="repeat")
        self.append("s", "assistant", "Latest owner completed.")
        self.append("s", "user", "consume shadowed call id")
        self.append("s", "tool", "inherited patch result", tool_call_id="repeat")
        self.append("s", "assistant", "Done with inherited result.")
        history = self.assert_pages_equal(limits=(1, 2, 3, 4, 5, 6, 9, 100))
        tools = [row for row in self.server._history_to_messages(history, profile_home=self.home)
                 if row["role"] == "tool"]
        self.assertEqual([row["name"] for row in tools], ["write_file", "write_file", "patch", "patch"])
        self.assertEqual([row["context"] for row in tools],
                         ["ancestor.txt", "ancestor.txt", "shadowed.txt", "shadowed.txt"])
        self.assertEqual(tools[1]["args"], {"path": "ancestor.txt", "content": "original"})
        self.assertEqual(tools[1]["content"], "inherited write result")
        self.assertEqual(tools[3]["content"], "inherited patch result")

    def seed_lineage(self):
        from agent.context_compressor import SUMMARY_PREFIX, _SUMMARY_END_MARKER
        self.append("s", "user", "root request")
        self.append("s", "assistant", "", tool_calls=[self.call(
            "inherited", "write_file", {"path": "lineage.txt", "content": "root bytes"})])
        self.append("s", "tool", "root result", tool_call_id="inherited")
        self.append("s", "assistant", "Root answer.")
        self.db.end_session("s", "compression")
        self.db.create_session("middle", source="tui", parent_session_id="s")
        self.append("middle", "user", f"{SUMMARY_PREFIX}\nroot summary\n{_SUMMARY_END_MARKER}")
        self.append("middle", "user", "middle request")
        self.append("middle", "tool", "middle inherited result", tool_call_id="inherited")
        self.append("middle", "assistant", "Middle answer.")
        self.db.end_session("middle", "compression")
        self.db.create_session("tip", source="tui", parent_session_id="middle")
        self.append("tip", "user", f"{SUMMARY_PREFIX}\nsecond summary\n{_SUMMARY_END_MARKER}")
        self.append("tip", "user", "tip request")
        self.append("tip", "tool", "tip inherited result", tool_call_id="inherited")
        self.append("tip", "assistant", "Tip answer.")
        return "tip"

    def test_multi_segment_compression_lineage_with_pure_summaries(self):
        sid = self.seed_lineage()
        self.assertEqual(self.db._resume_lineage_ids(sid), ["s", "middle", "tip"])
        self.assertIsNone(self.db.get_plain_conversation_window(sid, 100, None))
        self.assertIsNotNone(self.db.get_bounded_conversation_window(sid, 100, None))
        history = self.assert_pages_equal(sid, limits=(1, 2, 3, 4, 5, 6, 8, 100))
        messages = self.server._history_to_messages(history, profile_home=self.home)
        self.assertEqual(len(history), 12)
        self.assertEqual([m["text"] for m in messages if m["role"] == "user"],
                         ["root request", "middle request", "tip request"])
        tools = [m for m in messages if m["role"] == "tool"]
        self.assertEqual([m["content"] for m in tools],
                         ["root result", "middle inherited result", "tip inherited result"])
        self.assertTrue(all(m["args"] == {"path": "lineage.txt", "content": "root bytes"}
                            for m in tools))

    def test_lineage_and_page_reads_share_one_read_snapshot(self):
        sid = self.seed_lineage()
        self.assert_single_read_snapshot(
            lambda: self.db.get_bounded_conversation_window(sid, 8, None))

    def test_plain_reader_lineage_eligibility_uses_the_page_snapshot(self):
        self.append("s", "user", "plain snapshot request")
        self.append("s", "assistant", "Plain snapshot answer.")
        self.assert_single_read_snapshot(
            lambda: self.db.get_plain_conversation_window("s", 2, None))

    def assert_single_read_snapshot(self, read):
        real_read_ctx = self.db._read_ctx
        statements = []
        contexts = []

        @contextmanager
        def observed_read_ctx():
            contexts.append("read")
            with real_read_ctx() as conn:
                case = self

                class ObservedConnection:
                    def execute(self, sql, params=()):
                        command = sql.lstrip().split(None, 1)[0].upper()
                        statements.append(command)
                        if command in {"SELECT", "WITH"}:
                            case.assertTrue(conn.in_transaction,
                                            "lineage/shape/payload reads need the same snapshot")
                        return conn.execute(sql, params)

                    def __getattr__(self, name):
                        return getattr(conn, name)

                yield ObservedConnection()

        with patch.object(self.db, "_read_ctx", observed_read_ctx):
            self.assertIsNotNone(read())
        self.assertEqual(len(contexts), 1)
        self.assertEqual(statements.count("BEGIN"), 1)
        self.assertEqual(statements.count("ROLLBACK"), 1)

    def test_long_tool_history_decodes_only_the_selected_window(self):
        rows = []
        for turn in range(150):
            rows.extend([
                {"role": "user", "content": f"unique request {turn}", "timestamp": 10_000 + turn * 4},
                {"role": "assistant", "content": "", "timestamp": 10_001 + turn * 4,
                 "tool_calls": [self.call(f"call-{turn}", "write_file",
                                          {"path": f"turn-{turn}.txt", "content": f"value {turn}"})]},
                {"role": "tool", "content": {"turn": turn, "blob": "x" * 4096},
                 "tool_call_id": f"call-{turn}", "timestamp": 10_002 + turn * 4},
                {"role": "assistant", "content": f"answer {turn}", "timestamp": 10_003 + turn * 4},
            ])
        self.db.append_messages_batch("s", rows)
        history = self.canonical()
        params = {"page_limit": 8}
        expected = self.response(params, history=history, canonical=True)
        with (
            patch.object(self.db, "get_messages_as_conversation",
                         side_effect=AssertionError("full history fallback")),
            patch.object(self.db, "_decode_content", wraps=self.db._decode_content) as decode,
        ):
            self.assertEqual(self.response(params), expected)
        self.assertGreater(decode.call_count, 0)
        self.assertLessEqual(decode.call_count, 48, "decoding must scale with the page, not 600 rows")
        self.assertEqual(expected["result"]["count"], 600)

    def test_nonempty_assistant_commentary_is_projected_in_bounded_pages(self):
        self.append("s", "user", "explain this change")
        self.append("s", "assistant", "Completed the change.", reasoning="Planning in private.",
                    tool_calls=[self.call("commentary-call", "read_file", {"path": "review.txt"})],
                    codex_message_items=[{"type": "message", "role": "assistant", "phase": "commentary",
                                          "content": [{"type": "output_text", "text": "Checking the file."}]}])
        self.append("s", "tool", "reviewed file content", tool_call_id="commentary-call")
        self.append("s", "user", "finish the review")
        self.append("s", "assistant", "Review completed.")
        self.assertIsNone(self.db.get_plain_conversation_window("s", 100, None))
        self.assertIsNotNone(self.db.get_bounded_conversation_window("s", 100, None))
        history = self.assert_pages_equal(limits=(1, 2, 3, 4, 100))
        projected = self.server._history_to_messages(history, profile_home=self.home)
        self.assertEqual(projected[1]["text"], "Completed the change.")
        self.assertEqual(projected[1]["display_commentary"], ["Checking the file."])

    def test_unsupported_shapes_fail_closed_then_match_canonical_fallback(self):
        from agent.context_compressor import SUMMARY_PREFIX, _SUMMARY_END_MARKER
        cases = ("duplicate users", "nonmonotonic segments", "malformed calls", "invalid arguments",
                 "complex content", "composite summary")
        for index, case in enumerate(cases):
            sid = f"unsupported-{index}"
            self.db.create_session(sid, source="tui")
            self.append(sid, "user", "a unique request")
            owner_id = self.append(sid, "assistant", "", tool_calls=[self.call(
                "call", "write_file", {"path": "fallback.txt", "content": "safe"})])
            self.append(sid, "tool", "fallback result", tool_call_id="call")
            self.append(sid, "assistant", "First response.")
            if case == "duplicate users":
                self.append(sid, "user", "  a unique request  ")
            elif case == "nonmonotonic segments":
                child = f"unsupported-child-{index}"
                self.db.create_session(child, source="tui", parent_session_id=sid)
                self.append(child, "user", "child request")
                self.append(child, "assistant", "Child response.")
                # A late row in an ancestor makes segment ID ranges overlap.
                self.append(sid, "user", "late ancestor request")
                self.db.end_session(sid, "compression")
                sid = child
            elif case == "malformed calls":
                self.db._write_sql("UPDATE messages SET tool_calls = ? WHERE id = ?", ("not-json", owner_id))
            elif case == "invalid arguments":
                malformed = self.call("call", "write_file", {})
                malformed["function"]["arguments"] = "{"
                self.db._write_sql("UPDATE messages SET tool_calls = ? WHERE id = ?",
                                   (json.dumps([malformed]), owner_id))
            elif case == "complex content":
                self.append(sid, "user", [{"type": "text", "text": "structured request"}])
            else:
                self.append(sid, "user", f"{SUMMARY_PREFIX}\nsummary\n{_SUMMARY_END_MARKER}\n\nreal ask")
            self.append(sid, "assistant", "Fallback answer.")
            with self.subTest(case=case):
                self.assertIsNone(self.db.get_bounded_conversation_window(sid, 100, None))
                self.assert_pages_equal(sid, limits=(1, 2, 3, 4, 8, 100), bounded=False)

    def test_invalid_paging_parameters_and_cursors_match_canonical_errors(self):
        self.seed_tools()
        history = self.canonical()
        invalid_params = (
            {"page_limit": True}, {"page_limit": 0}, {"page_limit": -1}, {"page_limit": 101},
            {"page_limit": "4"}, {"page_limit": 1.5}, {"before_row_id": 1},
            {"page_limit": 4, "before_row_id": False}, {"page_limit": 4, "before_row_id": 0},
            {"page_limit": 4, "before_row_id": -1}, {"page_limit": 4, "before_row_id": "2"},
            {"page_limit": 4, "before_row_id": 1.5},
        )
        for params in invalid_params:
            with self.subTest(params=params):
                expected = self.response(params, history=history, canonical=True)
                self.assertEqual(expected["error"]["code"], 4023)
                with patch.object(self.db, "get_messages_as_conversation",
                                  side_effect=AssertionError("invalid params must not load history")):
                    self.assertEqual(self.response(params), expected)
        self.db.create_session("foreign", source="tui")
        foreign_id = self.append("foreign", "user", "foreign prompt")
        hidden_id = next(row["_row_id"] for row in history if row.get("display_kind") == "hidden")
        for cursor in (foreign_id, hidden_id, 999_999_999):
            params = {"page_limit": 4, "before_row_id": cursor}
            with self.subTest(cursor=cursor):
                expected = self.response(params, history=history, canonical=True)
                self.assertEqual(expected["error"]["code"], 4008)
                self.assertEqual(self.response(params), expected)

    def test_supported_visible_assistant_and_system_cursors_match_canonical(self):
        self.seed_tools()
        history = self.canonical()
        messages = self.server._history_to_messages(history, profile_home=self.home)
        for row in messages:
            if row.get("role") not in {"assistant", "system"}:
                continue
            params = {"page_limit": 5, "before_row_id": row["row_id"]}
            with self.subTest(cursor=row["row_id"]):
                expected = self.response(params, history=history, canonical=True)
                with patch.object(self.db, "get_messages_as_conversation",
                                  side_effect=AssertionError("full history fallback")):
                    self.assertEqual(self.response(params), expected)

    def test_legacy_plain_contract_remains_available(self):
        for turn in range(4):
            self.append("s", "user", f"plain request {turn}")
            self.append("s", "assistant", f"plain answer {turn}")
        self.assertIsNotNone(self.db.get_plain_conversation_window("s", 4, None))
        self.assert_pages_equal(limits=(1, 2, 3, 4, 8, 100))

    def test_session_meta_does_not_invent_an_older_page(self):
        self.append("s", "session_meta", "gateway bookkeeping")
        self.append("s", "user", "only request")
        self.append("s", "assistant", "Only answer.")
        self.assertIsNone(self.db.get_plain_conversation_window("s", 2, None))
        history = self.assert_pages_equal(limits=(1, 2, 3, 100))
        expected = self.response({"page_limit": 2}, history=history, canonical=True)
        self.assertEqual(expected["result"]["count"], 3)
        self.assertIsNone(expected["result"]["previous_cursor"])

    def test_singleton_plain_transcript_has_no_previous_cursor(self):
        self.append("s", "user", "single prompt")
        self.assertIsNotNone(self.db.get_plain_conversation_window("s", 1, None))
        self.assert_pages_equal(limits=(1, 2, 100))
        self.assertIsNone(self.response({"page_limit": 1})["result"]["previous_cursor"])

    def test_whitespace_withheld_prompt_fails_closed_and_matches_canonical(self):
        self.append("s", "user", "first request")
        self.append("s", "assistant", "First answer.")
        hidden = self.append("s", "user", "placeholder", display_metadata={"withheld_prompt": " "})
        self.append("s", "assistant", "Second answer.")
        self.assertIsNone(self.db.get_bounded_conversation_window("s", 100, None))
        history = self.assert_pages_equal(limits=(1, 2, 3, 4, 100), bounded=False)
        messages = self.server._history_to_messages(history, profile_home=self.home)
        self.assertNotIn(hidden, [m.get("row_id") for m in messages])

    def test_branch_metadata_keeps_its_canonical_lineage_scope(self):
        self.append("s", "user", "parent request")
        self.append("s", "assistant", "Parent answer.")
        self.db.end_session("s", "compression")
        for marker, target, expected_ids in (
            ("_branched_from", "s", ["child"]),
            ("_branched_from", "old-unrelated-parent", ["s", "child"]),
            ("_delegate_from", "s", ["child"]),
            ("_reset_from", "s", ["child"]),
        ):
            # Separate IDs let each fixture retain independent lineage metadata.
            sid = f"child-{marker}-{target}"
            self.db.create_session(sid, source="tui", parent_session_id="s",
                                   model_config={marker: target})
            self.append(sid, "user", f"child request for {marker} {target}")
            self.append(sid, "assistant", "Child answer.")
            expected = [sid if value == "child" else value for value in expected_ids]
            with self.subTest(marker=marker, target=target):
                self.assertEqual(self.db._resume_lineage_ids(sid), expected)
                self.assertIsNotNone(self.db.get_bounded_conversation_window(sid, 100, None))
                self.assert_pages_equal(sid, limits=(1, 2, 3, 4, 100))

    def test_duplicate_json_call_keys_fail_closed_and_restore_last_key_owner(self):
        args = {"path": "last-key.txt", "content": "last-key bytes"}
        encoded_args = json.dumps(json.dumps(args))
        final_function = json.dumps({"name": "write_file", "arguments": json.dumps(args)})
        first_function = json.dumps({"name": "read_file", "arguments": json.dumps({"path": "wrong.txt"})})
        raw_calls = (
            '[{"id":"t","id":"u","function":' + final_function + '}]',
            '[{"id":"u","function":' + first_function + ',"function":' + final_function + '}]',
            '[{"id":"u","function":{"name":"read_file","name":"write_file",'
            '"arguments":' + encoded_args + '}}]',
        )
        for index, raw in enumerate(raw_calls):
            sid = f"duplicate-json-{index}"
            self.db.create_session(sid, source="tui")
            self.append(sid, "user", f"older request {index}")
            owner = self.append(sid, "assistant", "", tool_calls=[self.call("u", "write_file", args)])
            self.db._write_sql("UPDATE messages SET tool_calls = ? WHERE id = ?", (raw, owner))
            self.append(sid, "assistant", "Older answer.")
            self.append(sid, "user", f"newer request {index}")
            self.append(sid, "tool", "last-key result", tool_call_id="u")
            self.append(sid, "assistant", "Newer answer.")
            with self.subTest(duplicate=index):
                self.assertIsNone(self.db.get_bounded_conversation_window(sid, 3, None))
                history = self.assert_pages_equal(sid, limits=(2, 3, 4, 100), bounded=False)
                expected = self.response({"page_limit": 3}, history=history, canonical=True)
                tool = next(row for row in expected["result"]["messages"] if row["role"] == "tool")
                self.assertEqual(tool["name"], "write_file")
                self.assertEqual(tool["args"], args)
                self.assertEqual(tool["context"], "last-key.txt")
                self.assertEqual(tool["content"], "last-key result")

    def test_oversized_hidden_span_refuses_before_decoding_then_falls_back_exactly(self):
        limit = 2
        self.append("s", "user", "older visible request")
        self.append("s", "assistant", "Older visible answer.")
        self.append("s", "user", "request before hidden span")
        for index in range(4 * limit + 33):
            self.append("s", "assistant", f"internal scaffold {index}", display_kind="hidden")
        self.append("s", "assistant", "Answer after hidden span.")
        self.assertIsNotNone(self.db.get_bounded_conversation_window("s", 100, None))
        with patch.object(self.db, "_decode_content", wraps=self.db._decode_content) as decode:
            self.assertIsNone(self.db.get_bounded_conversation_window("s", limit, None))
        self.assertEqual(decode.call_count, 0, "span admission must precede payload decoding")
        history = self.canonical()
        expected = self.response({"page_limit": limit}, history=history, canonical=True)
        with patch.object(self.db, "get_messages_as_conversation",
                          wraps=self.db.get_messages_as_conversation) as full:
            self.assertEqual(self.response({"page_limit": limit}), expected)
        full.assert_called_once_with("s", include_ancestors=True, include_row_ids=True)
        self.assert_pages_equal(limits=(1, 2, 3, 4, 100), bounded=False)

    def test_projected_address_drift_falls_back_to_full_canonical_response(self):
        self.seed_tools()
        history = self.canonical()
        params = {"page_limit": 4}
        expected = self.response(params, history=history, canonical=True)
        projector = self.server._history_to_messages
        projection_calls = []

        def drift_only_in_bounded_projection(rows, **kwargs):
            projected = projector(rows, **kwargs)
            projection_calls.append(projected)
            # Simulate a future display filter removing an SQL-selected row.
            return projected[:-1] if len(projection_calls) == 1 else projected

        with (
            patch.object(self.server, "_history_to_messages", side_effect=drift_only_in_bounded_projection),
            patch.object(self.db, "get_bounded_conversation_window",
                         wraps=self.db.get_bounded_conversation_window) as bounded,
            patch.object(self.db, "get_messages_as_conversation",
                         wraps=self.db.get_messages_as_conversation) as full,
        ):
            self.assertEqual(self.response(params), expected)
        bounded.assert_called_once_with("s", 4, None)
        full.assert_called_once_with("s", include_ancestors=True, include_row_ids=True)
        self.assertEqual(len(projection_calls), 2)

    def test_empty_hidden_and_summary_only_transcripts_need_no_user_boundary(self):
        from agent.context_compressor import SUMMARY_PREFIX, _SUMMARY_END_MARKER
        for case in ("empty", "hidden", "summary"):
            sid = f"no-visible-{case}"
            self.db.create_session(sid, source="tui")
            if case == "hidden":
                self.append(sid, "assistant", "Internal state.", display_kind="hidden")
            elif case == "summary":
                self.append(sid, "user", f"{SUMMARY_PREFIX}\nold context\n{_SUMMARY_END_MARKER}")
            with self.subTest(case=case):
                self.assertIsNotNone(self.db.get_bounded_conversation_window(sid, 1, None))
                history = self.assert_pages_equal(sid, limits=(1, 2, 100))
                expected = self.response({"page_limit": 1}, history=history, canonical=True)
                self.assertEqual(expected["result"], {
                    "count": 0 if case == "empty" else 1, "messages": [], "previous_cursor": None})


if __name__ == "__main__":
    unittest.main()

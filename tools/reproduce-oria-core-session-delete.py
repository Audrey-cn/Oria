"""Offline gateway-method reproduction; only touches a freshly created temp home.

Run with a Python that has Oria Core state dependencies (PyYAML):
  python tools/reproduce-oria-core-session-delete.py
No model, credentials, production database or gateway process is needed.
"""
from __future__ import annotations

import ast
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import types
from contextlib import contextmanager


def main():
    with tempfile.TemporaryDirectory(prefix="newcc-delete-repro-") as temp:
        home = Path(temp)
        os.environ["ORIA_CORE_HOME"] = str(home)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime/oria-engine"))
        from oria_core_state import SessionDB
        from tui_gateway import methods_session

        db = SessionDB(db_path=home / "state.db")
        sessions_dir = home / "sessions"
        sessions_dir.mkdir(exist_ok=True)
        live = {}

        @contextmanager
        def profile_db(_params):
            yield db

        namespace = {
            "_sessions": live,
            "_sessions_lock": threading.RLock(),
            "_profile_home": lambda _profile: None,
            "_profile_db": profile_db,
            "get_oria_core_home": lambda: home,
            "Path": Path,
            "_ok": lambda rid, result: {"id": rid, "result": result},
            "_err": lambda rid, code, message: {"id": rid, "error": {"code": code, "message": message}},
        }
        def handler(method):
            original = next(fn for name, fn in methods_session._registry._pending if name == method)
            return types.FunctionType(original.__code__, namespace, original.__name__, original.__defaults__, original.__closure__)

        delete = handler("session.delete")

        def seed(sid, **kwargs):
            db.create_session(sid, "cli", **kwargs)
            for suffix in (".json", ".jsonl"):
                (sessions_dir / f"{sid}{suffix}").write_text("{}")
            (sessions_dir / f"request_dump_{sid}_1.json").write_text("{}")

        def check_removed(ids):
            for sid in ids:
                assert db.get_session(sid) is None, sid
                assert not list(sessions_dir.glob(f"*{sid}*")), sid
            assert db._conn.execute("PRAGMA foreign_key_check").fetchall() == []

        try:
            seed("current")
            live["transport-current"] = {"session_key": "current"}
            blocked = delete(1, {"session_id": "current"})
            assert blocked["error"]["code"] == 4023, blocked
            assert db.get_session("current") is not None
            # Electron's close-before-delete ordering has a separate service unit test.
            # Here removal of the transport binding models successful close.
            live.clear()
            assert "result" in delete(2, {"session_id": "current"})
            check_removed(["current"])
            print("PASS current: active binding refused (4023); unbind then delete removes row/files")

            # Verify the real close/activate transport behavior without importing
            # the whole model server. Compile its actual payload helper; stub only
            # unrelated status/approval collaborators and omit DB history loading.
            detached, attached = object(), object()
            namespace.update({
                "_session_resume_lock": threading.RLock(),
                "_durable_queue_requires_parking": lambda session: True,
                "_detached_ws_transport": detached,
                "_schedule_ws_orphan_reap": lambda sid: None,
                "_sess_nowait": lambda params, rid: (live[params["session_id"]], None),
                "current_transport": lambda: attached,
                "_stdio_transport": attached,
                "is_truthy_value": bool,
                "time": time,
                "_inflight_snapshot": lambda session: None,
                "_queued_prompt_snapshot": lambda session: None,
                "_fallback_session_info": lambda session: {},
                "_session_lookup_key": lambda session, fallback: session["session_key"],
                "_session_live_status": lambda sid, session: "busy",
                "_pending_approval_request_payload": lambda sid: None,
                "_pending_clarify_request_payload": lambda sid: None,
            })
            server_path = Path(methods_session.__file__).with_name("server.py")
            parsed = ast.parse(server_path.read_text())
            payload = next(node for node in parsed.body if isinstance(node, ast.FunctionDef) and node.name == "_live_session_payload")
            module = ast.Module(body=[ast.ImportFrom(module="__future__", names=[ast.alias(name="annotations")], level=0), payload], type_ignores=[])
            exec(compile(ast.fix_missing_locations(module), str(server_path), "exec"), namespace)
            seed("parked")
            live["queued-transport"] = {"session_key": "parked", "transport": attached, "history_lock": threading.RLock()}
            assert handler("session.close")(7, {"session_id": "queued-transport"})["result"] == {"closed": False, "parked": True}
            assert live["queued-transport"]["transport"] is detached
            assert delete(8, {"session_id": "parked"})["error"]["code"] == 4023
            assert "result" in handler("session.activate")(9, {"session_id": "queued-transport", "omit_messages": True})
            assert live["queued-transport"]["transport"] is attached
            live.clear()
            assert "result" in delete(10, {"session_id": "parked"})
            check_removed(["parked"])
            print("PASS parked transport: real close detaches; real activate/payload helper restores connection")

            seed("tools24")
            for index in range(24):
                db.append_message("tools24", "assistant", "tool call", tool_calls=[{
                    "id": f"call-{index}", "type": "function",
                    "function": {"name": "terminal", "arguments": "{}"},
                }])
                db.append_message("tools24", "tool", f"result {index}", tool_call_id=f"call-{index}")
            assert db.get_session("tools24")["tool_call_count"] >= 24
            assert "result" in delete(3, {"session_id": "tools24"})
            check_removed(["tools24"])
            assert db._conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0] == 0
            print("PASS tools24: 24 tool calls/results deleted with messages and files")

            seed("root")
            seed("compact", parent_session_id="root")
            seed("delegate", parent_session_id="compact", model_config={"_delegate_from": "compact"})
            seed("nested", parent_session_id="delegate", model_config={"_delegate_from": "delegate"})
            seed("branch", parent_session_id="compact", model_config={"_branched_from": "compact"})
            db._execute_write(lambda conn: conn.execute("UPDATE sessions SET end_reason='compression' WHERE id='root'"))
            targets = db.get_session_delete_targets("compact")
            assert set(targets) == {"root", "compact", "delegate", "nested"}, targets
            live["child-transport"] = {"session_key": "delegate"}
            assert delete(4, {"session_id": "compact"})["error"]["code"] == 4023
            live.clear()
            assert "result" in delete(5, {"session_id": "compact"})
            check_removed(targets)
            assert db.get_session("branch")["parent_session_id"] is None
            assert (sessions_dir / "branch.json").exists()
            print("PASS lineage: compression + nested delegates deleted; independent branch retained/orphaned")

            # Exercise refusal propagation with an explicitly synthetic trigger.
            # Synthetic example. The original error was incomplete.
            seed("protected")
            db._conn.execute("CREATE TRIGGER repro_refusal BEFORE DELETE ON sessions WHEN OLD.id='protected' BEGIN SELECT RAISE(ABORT, 'Refusing synthetic protected session deletion'); END")
            db._conn.commit()
            refusal = delete(6, {"session_id": "protected"})
            assert refusal["error"] == {"code": 5036, "message": "delete failed: Refusing synthetic protected session deletion"}, refusal
            assert db.get_session("protected") is not None
            assert (sessions_dir / "protected.json").exists()
            print("PASS synthetic trigger: transaction rolls back; gateway error=" + json.dumps(refusal, ensure_ascii=False))
            triggers = db._conn.execute("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND (lower(sql) LIKE '%refus%' OR lower(sql) LIKE '%raise(%')").fetchall()
            assert [row["name"] for row in triggers] == ["repro_refusal"]
            print("PASS schema: only our synthetic trigger contains Refus/RAISE")
        finally:
            db.close()


if __name__ == "__main__":
    main()

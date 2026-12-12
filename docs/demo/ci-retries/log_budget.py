"""Compare production terminal-result policies on a fixed, synthetic CI stream."""

import json
import os
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from replay import arrival_key, fixture


def measure(events, home):
    # Import only after selecting the disposable profile. No agent or model is started.
    sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "runtime/oria-engine"))
    from gateway.session_oria_engineering import engineering_scope, tool_budget
    from tools.budget_config import DEFAULT_BUDGET
    from tools.tool_result_storage import extract_persisted_path, maybe_persist_tool_result

    def store(text, limit):
        with engineering_scope(limit):
            config = tool_budget("terminal", DEFAULT_BUDGET)
            message = maybe_persist_tool_result(text, "terminal", "ci", config=config)
        archive = extract_persisted_path(message)
        if not archive:
            if message != text:
                raise ValueError("Log was truncated without a readable archive.")
            return message
        path = Path(archive)
        if not path.is_relative_to(home) or path.read_bytes() != text.encode():
            raise ValueError("Archive does not match the original log.")
        # Keep the receipt and preview. Only the random temporary path varies across machines.
        return message.replace(archive, "/profile/cache/spillover/ci.txt")

    lines = [f"{r['job']} attempt={r['attempt']} status={r['status']}\n" for r in events]
    for size in (20, 200, 2000, len(lines)):
        text = "".join(lines[:size])
        yield {"lines": size, "default": store(text, None), "strict": store(text, 4000)}


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        os.environ.update(HOME=str(root), USERPROFILE=str(root), ORIA_CORE_HOME=str(root))
        rows, _ = fixture()
        print(json.dumps(list(measure(sorted(rows, key=arrival_key), root))))

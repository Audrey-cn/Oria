"""Desktop optional startup work begins only after a successfully sent ready frame."""
import asyncio
import json

import pytest

from tui_gateway import server
from tui_gateway import ws as ws_mod


@pytest.mark.parametrize("fail_send", [False, True])
def test_ready_callback_runs_only_after_the_ready_frame_is_sent(monkeypatch, fail_send):
    monkeypatch.setattr(ws_mod, "_start_backend_liveness", lambda: None)
    monkeypatch.setattr(ws_mod, "_note_dashboard_client_activity", lambda **kw: None)
    monkeypatch.setattr(server, "_ensure_skin_watcher", lambda: None)
    monkeypatch.setattr(server, "_ensure_lease_watcher", lambda: None)
    monkeypatch.setattr(server, "resolve_skin", dict)
    monkeypatch.setattr(server, "_WS_ORPHAN_REAP_GRACE_S", 0)
    sent = []
    callbacks = []

    class Socket:
        async def accept(self):
            pass

        async def send_text(self, line):
            if fail_send:
                raise OSError("send failed")
            sent.append(json.loads(line))

        async def receive_text(self):
            raise ws_mod._WebSocketDisconnect()

        async def close(self, **kwargs):
            pass

    def ready():
        assert sent[0]["params"]["type"] == "gateway.ready"
        callbacks.append(True)

    asyncio.run(ws_mod.handle_ws(Socket(), on_ready=ready))
    assert callbacks == ([] if fail_send else [True])

import asyncio
import contextlib
import json
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest


@pytest.mark.asyncio
async def test_native_socket_warms_and_invalidates_sessionless_cache(tmp_path, monkeypatch):
    from agent import desktop_vault
    from agent.secret_scope import build_profile_secret_scope
    from gateway.runtime_bootstrap import _PURPOSE_CAPABILITIES
    from tui_gateway import server, ws

    root = tmp_path / "instance"
    (root / "profiles/work").mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    monkeypatch.setattr(ws, "_start_backend_liveness", lambda: None)
    monkeypatch.setattr(ws, "_note_dashboard_client_activity", lambda **kw: None)
    monkeypatch.setattr(server, "_ensure_skin_watcher", lambda: None)
    monkeypatch.setattr(server, "_ensure_lease_watcher", lambda: None)
    monkeypatch.setattr(server, "resolve_skin", dict)
    monkeypatch.setattr(server, "_skin_home_for", lambda *_: None)
    actor = SimpleNamespace(profile_id=str(root), capabilities=_PURPOSE_CAPABILITIES["interactive"])
    conn = SimpleNamespace(host_scoped=True, actor=actor, close=AsyncMock())
    monkeypatch.setattr(ws, "_authority_connection", lambda *args: conn)
    ready = asyncio.Event()
    inbound = asyncio.Queue()
    requests = []
    credential = "one-secret"

    class Socket:
        headers = {"x-oria-vault": "1", "x-oria-profile-vault": "1"}

        async def accept(self):
            pass

        async def send_text(self, text):
            frame = json.loads(text)
            if frame.get("method") == "oria.vault.profile_secrets":
                requests.append(frame["params"])
                secret = credential if frame["params"]["profile"] == "work" else "root-secret"
                inbound.put_nowait({"jsonrpc": "2.0", "id": frame["id"], "result": {"secrets": {"MY_TOKEN": secret}}})
            elif frame.get("method") == "event" and frame["params"]["type"] == "gateway.ready":
                assert frame["params"]["payload"]["profile_vault"]
                ready.set()

        async def receive_text(self):
            frame = await inbound.get()
            if frame is None:
                raise ws._WebSocketDisconnect()
            return json.dumps(frame)

        async def close(self, **kwargs):
            pass

    serving = asyncio.create_task(ws.handle_ws(Socket(), auth_identity={"provider": "local", "native_bootstrap": True}))
    try:
        await asyncio.wait_for(ready.wait(), 10)
        assert build_profile_secret_scope(root / "profiles/work")["MY_TOKEN"] == "one-secret"
        credential = "two-secret"
        desktop_vault.invalidate_profile_secrets("work")
        refreshed = await asyncio.to_thread(build_profile_secret_scope, root / "profiles/work")
        assert refreshed["MY_TOKEN"] == "two-secret"
        assert requests == [{"profile": "default"}, {"profile": "work"}, {"profile": "work"}]
    finally:
        inbound.put_nowait(None)
        await asyncio.wait_for(serving, 10)
    assert desktop_vault.fetch_profile_secrets("work") == {}


@pytest.mark.asyncio
@pytest.mark.parametrize(("failure", "expected"), [
    ("send", "profile_vault_send_failed"),
    ("receive", "profile_vault_disconnect(code=1005)"),
    ("deadline", "profile_vault_timeout"),
    ("invalid", RuntimeError),
    ("mixed_reply", RuntimeError),
    ("internal_timeout", TimeoutError),
    ("cancelled", asyncio.CancelledError),
])
async def test_interrupted_vault_never_publishes_partial_secrets_or_ready(
        failure, expected, tmp_path, monkeypatch, caplog):
    from agent import desktop_vault
    from gateway.runtime_bootstrap import _PURPOSE_CAPABILITIES
    from tui_gateway import server, ws

    root = tmp_path / "instance"
    (root / "profiles/work").mkdir(parents=True)
    monkeypatch.setenv("ORIA_CORE_HOME", str(root))
    actor = SimpleNamespace(profile_id=str(root), capabilities=_PURPOSE_CAPABILITIES["interactive"])
    conn = SimpleNamespace(host_scoped=True, actor=actor, close=AsyncMock())
    monkeypatch.setattr(ws, "_authority_connection", lambda *args: conn)
    monkeypatch.setattr(ws, "_note_dashboard_client_activity", lambda **kw: None)
    monkeypatch.setattr(server, "register_live_transport", register := Mock())
    monkeypatch.setattr(desktop_vault, "attach_profile_host", attach := Mock())
    if failure == "deadline":
        # Trigger a real deadline while awaiting the second reply, independent of
        # executor speed or whether the initial directory scan yields to the loop.
        deadline = asyncio.timeout(None)
        monkeypatch.setattr(asyncio, "timeout", lambda _: deadline)
    caplog.set_level(logging.INFO, logger=ws.__name__)
    frames = []

    async def send_text(line):
        frames.append(json.loads(line))
        if len(frames) == 2 and failure == "send":
            raise ws._WebSocketDisconnect(1005)

    async def receive_text():
        if len(frames) == 1:
            return json.dumps({"jsonrpc": "2.0", "id": frames[0]["id"],
                               "result": {"secrets": {"MY_TOKEN": "partial-secret"}}})
        if failure == "internal_timeout":
            raise TimeoutError("unrelated timeout")
        if failure == "deadline":
            deadline.reschedule(asyncio.get_running_loop().time())
            await asyncio.Event().wait()
        if failure == "cancelled":
            raise asyncio.CancelledError
        if failure == "invalid":
            return json.dumps({"jsonrpc": "2.0", "id": "wrong-id"})
        if failure == "mixed_reply":
            return json.dumps({"jsonrpc": "2.0", "id": frames[-1]["id"],
                               "result": {"secrets": {}}, "error": {"code": -32603}})
        raise ws._WebSocketDisconnect(1005, "private client reason")

    socket = SimpleNamespace(headers={"x-oria-vault": "1", "x-oria-profile-vault": "1"},
                             accept=AsyncMock(), send_text=send_text, receive_text=receive_text, close=AsyncMock())
    on_ready = Mock()
    interrupted = isinstance(expected, str)
    with contextlib.nullcontext() if interrupted else pytest.raises(expected):
        await ws.handle_ws(socket, auth_identity={"provider": "local", "native_bootstrap": True}, on_ready=on_ready)
    if interrupted:
        assert f"reason={expected}" in caplog.text
    assert "partial-secret" not in caplog.text and "private client reason" not in caplog.text
    assert [frame["method"] for frame in frames] == ["oria.vault.profile_secrets"] * 2
    attach.assert_not_called()
    register.assert_not_called()
    on_ready.assert_not_called()
    conn.close.assert_awaited_once()
    socket.close.assert_awaited_once()

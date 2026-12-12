import asyncio
from contextlib import asynccontextmanager
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace

import pytest


@pytest.mark.platforms("linux", "macos")
@pytest.mark.asyncio
@pytest.mark.parametrize("http", [True, False])
async def test_private_helpers_can_mint_without_loading_the_async_client(http):
    from gateway.control_socket import GatewayControlServer
    from gateway.runtime_bootstrap import TicketStore

    # Use a short direct socket. A long-home pointer legitimately needs the server's path hash.
    with TemporaryDirectory(dir="/tmp") as directory:
        home = Path(directory).resolve()
        profile = str(home)
        identity = {
            "state": "ready", "runtime_protocol": 1, "authority_epoch": 1, "instance_id": "owner",
            "api_origin": "http://127.0.0.1:8444", "supervisor": "none",
            "served_profiles": [{"home": profile, "profile_id": profile}],
            "capabilities": ["session-authority-v1", "native-http-v1"],
        }
        server = GatewayControlServer(home, verb_handlers={"identify": lambda: identity})
        store = server.ticket_store = TicketStore("owner", frozenset({profile}))
        assert await server.start()
        try:
            args = ["--http-ticket", "owner", ""] if http else ["--bootstrap-only", "--discover-only"]
            code = (
                "import sys; sys.modules['asyncio'] = sys.modules['gateway.drain_control'] = None; "
                "from tui_gateway import newcc_gateway_bridge; newcc_gateway_bridge.main()"
            )
            result = await asyncio.to_thread(
                subprocess.run, [sys.executable, "-c", code, *args], cwd=Path(__file__).resolve().parents[2],
                env={**os.environ, "HOME": profile, "ORIA_CORE_HOME": profile},
                capture_output=True, text=True, timeout=10,
            )
            assert result.returncode == 0, result.stderr
            payload = json.loads(result.stdout)
            ticket = payload if http else payload["ticket"]
            assert ticket not in result.stderr
            purpose = "native-http" if http else "interactive"
            grant = store.redeem(ticket, profile_id=profile, purpose=purpose)
            assert grant["scope"] == ("profile" if http else "host")
            with pytest.raises(PermissionError):
                store.redeem(ticket, profile_id=profile, purpose=purpose)
        finally:
            await server.stop()


@pytest.mark.asyncio
async def test_keepalive_is_connection_scoped_and_private(tmp_path, monkeypatch):
    from gateway.session_contract import CANONICAL_GATEWAY_PROTOCOL
    import oria_core_constants
    from tui_gateway import newcc_gateway_bridge as bridge
    from websockets.asyncio import client

    frames = asyncio.Queue()
    sleeping = asyncio.Event()
    cancelled = asyncio.Event()
    sleeps = []

    async def sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) == 2:
            sleeping.set()
            try:
                await asyncio.Future()
            finally:
                cancelled.set()

    class Socket:
        subprotocol = CANONICAL_GATEWAY_PROTOCOL

        async def send(self, line):
            request = json.loads(line)
            assert request['method'] == 'gateway.ping'
            await frames.put(json.dumps({'id': request['id'], 'result': {'ok': True}}))
            await frames.put(json.dumps({'id': 12, 'result': 'forwarded'}))

        async def __aiter__(self):
            await sleeping.wait()
            yield await frames.get()
            yield await frames.get()

    @asynccontextmanager
    async def connect(url, **options):
        assert options['max_size'] == 24 * 1024 * 1024
        yield Socket()

    def ensure(home, *, timeout, idle_exit):
        assert home == tmp_path and idle_exit is False
        return SimpleNamespace(state='ready', endpoint='local')

    monkeypatch.setattr(oria_core_constants, 'get_oria_core_home', lambda: tmp_path)
    monkeypatch.setattr(bridge, 'ensure_gateway_runtime', ensure)
    monkeypatch.setattr(bridge, '_session_ticket', lambda *args, **kwargs: 'ticket')
    monkeypatch.setattr(bridge, 'gateway_ws_target', lambda *args: ('ws://local', []))
    monkeypatch.setattr(client, 'connect', connect)
    monkeypatch.setattr(bridge, 'threading', SimpleNamespace(Thread=lambda **kwargs: SimpleNamespace(start=lambda: None)))
    monkeypatch.setattr(asyncio, 'sleep', sleep)

    output = StringIO()
    await asyncio.wait_for(bridge._serve(output), timeout=5)
    assert sleeps == [15, 15]
    assert cancelled.is_set()
    assert json.loads(output.getvalue()) == {'id': 12, 'result': 'forwarded'}


@pytest.mark.parametrize("discover_only", [True, False])
def test_bootstrap_exits_with_one_private_handshake(tmp_path, monkeypatch, capsys, discover_only):
    from oria_core_cli import gateway_runtime
    from tui_gateway import newcc_gateway_bridge as bridge
    import oria_core_constants
    import sys

    endpoint = gateway_runtime.GatewayEndpoint(
        str(tmp_path), "owner", 1, 1, "http://127.0.0.1:8444", "none",
        frozenset({"native-http-v1"}), pid=4812)
    def observe(home, **options):
        print("diagnostics stay off the handshake pipe")
        assert home == tmp_path
        assert options == ({"timeout": 2} if discover_only else {"timeout": 45, "idle_exit": False})
        return gateway_runtime.GatewayDiscovery("ready", endpoint)

    def ticket(home, target, *, scope):
        assert (home, target, scope) == (tmp_path, endpoint, "host")
        return "private-grant"

    monkeypatch.setattr(oria_core_constants, "get_oria_core_home", lambda: tmp_path)
    if discover_only:
        monkeypatch.setattr(gateway_runtime, "discover_gateway_endpoint", observe)
    else:
        monkeypatch.setattr(bridge, "ensure_gateway_runtime", observe)
    monkeypatch.setattr(bridge, "_session_ticket", ticket)
    monkeypatch.setattr(sys, "argv", ["bridge", "--bootstrap-only"] + (["--discover-only"] if discover_only else []))
    bridge.main()
    captured = capsys.readouterr()
    assert len(captured.out.splitlines()) == 1
    assert "diagnostics" in captured.err and "private-grant" not in captured.err
    assert json.loads(captured.out) == {
        "ws_url": "ws://127.0.0.1:8444/api/ws", "api_origin": "http://127.0.0.1:8444",
        "ticket": "private-grant", "pid": 4812, "instance_id": "owner", "native_http": True}


def test_http_ticket_binds_to_profile_and_current_owner(tmp_path, monkeypatch):
    import oria_core_constants
    from oria_core_cli import gateway_runtime
    from tui_gateway import newcc_gateway_bridge as bridge

    target = tmp_path / "profiles" / "work"
    endpoint = SimpleNamespace(instance_id="owner")
    def discover(home, *, timeout):
        assert home == target
        return gateway_runtime.GatewayDiscovery("ready", endpoint)
    def mint(home, advertised, *, purpose):
        assert (home, advertised, purpose) == (target, endpoint, "native-http")
        return "one-use-grant"
    monkeypatch.setattr(oria_core_constants, "get_oria_core_home", lambda: tmp_path)
    monkeypatch.setattr(gateway_runtime, "discover_gateway_endpoint", discover)
    monkeypatch.setattr(bridge, "_session_ticket", mint)
    assert bridge.http_ticket("owner", "work") == "one-use-grant"
    with pytest.raises(RuntimeError, match="owner changed"):
        bridge.http_ticket("old-owner", "work")
    with pytest.raises(ValueError, match="Invalid Oria Core profile"):
        bridge.http_ticket("owner", "../escape")


@pytest.mark.asyncio
async def test_gateway_dashboard_accepts_native_ticket_for_skills(tmp_path, monkeypatch):
    import httpx
    from gateway.run_api import GatewayRuntimeAPI
    from gateway.runtime_bootstrap import TicketStore
    from oria_core_cli import web_server

    home = str(tmp_path)
    store = TicketStore("owner", frozenset({home}))
    runner = SimpleNamespace(
        _draining=False, session_ticket_store=store,
        session_authority=SimpleNamespace(instance_id="owner", profile_id=home,
                                          db=SimpleNamespace(db_path=tmp_path / "state.db")),
        session_runtime_descriptor={"state": "ready", "instance_id": "owner",
                                    "served_profiles": [{"profile_id": home, "home": home}]})
    state = web_server.app.state
    for name, value in {"gateway_runner": runner, "bound_host": "127.0.0.1", "bound_port": 8081}.items():
        monkeypatch.setattr(state, name, value, raising=False)
    app = GatewayRuntimeAPI(web_server.app, runner, web_server.app)
    ticket = store.mint(profile_id=home, subject="local-user", purpose="native-http")
    headers = {"X-Oria-Core-Gateway-Ticket": ticket}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://127.0.0.1:8081") as client:
        response = await client.get("/api/skills", headers=headers)
        assert response.status_code == 200, response.text
        assert isinstance(response.json(), list)
        assert (await client.get("/api/skills", headers=headers)).status_code == 401

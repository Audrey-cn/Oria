"""Private Oria gateway discovery, ticket minting, and legacy stdio relay."""
from __future__ import annotations

from oria_core_startup_timing import StartupTiming

_startup = StartupTiming("bridge")

import contextlib
import json
import os
import sys
import threading

from oria_core_cli.gateway_runtime import ensure_gateway_runtime
from oria_core_cli.gateway_runtime_discovery import _session_ticket, gateway_ws_target

_startup.mark("imports")


async def _serve(output, *, discover_only=False):
    import asyncio
    from oria_core_constants import get_oria_core_home
    from websockets.asyncio.client import connect
    from gateway.session_contract import CANONICAL_GATEWAY_PROTOCOL

    _startup.mark("transport_imports")
    home = get_oria_core_home().resolve()
    if discover_only:
        from oria_core_cli.gateway_runtime import discover_gateway_endpoint
        observed = await asyncio.to_thread(discover_gateway_endpoint, home, timeout=2)
    else:
        observed = await asyncio.to_thread(ensure_gateway_runtime, home, timeout=45, idle_exit=False)
    _startup.mark("ensure_runtime")
    if observed.state != "ready" or observed.endpoint is None:
        raise RuntimeError(f"Gateway {observed.state}: {observed.reason_code or 'not_ready'}")
    ticket = await asyncio.to_thread(_session_ticket, home, observed.endpoint, scope="host")
    _startup.mark("ticket")
    url, protocols = gateway_ws_target(observed.endpoint, ticket)
    async with connect(url, subprotocols=protocols, proxy=None, additional_headers={"X-Oria-Vault": "1"}, open_timeout=5,
                       max_size=24 * 1024 * 1024) as socket:
        if socket.subprotocol != CANONICAL_GATEWAY_PROTOCOL:
            raise RuntimeError("Gateway protocol mismatch")
        _startup.mark("authenticated_socket")

        loop = asyncio.get_running_loop()
        pending = asyncio.Queue(maxsize=16)

        def read_input():
            # A pipe read cannot be cancelled on every platform. Keep it out of
            # the asyncio executor so a broken socket can exit without waiting.
            buffer = b""
            while not loop.is_closed():
                chunk = os.read(sys.stdin.fileno(), 64 * 1024)
                if not chunk:
                    asyncio.run_coroutine_threadsafe(pending.put(None), loop).result()
                    return
                *lines, buffer = (buffer + chunk).split(b"\n")
                for line in lines:
                    asyncio.run_coroutine_threadsafe(pending.put(line.decode("utf-8")), loop).result()

        async def forward_input():
            while (line := await pending.get()) is not None:
                await socket.send(line.rstrip("\r\n"))

        # Electron allocates numeric RPC IDs. Keep bridge-owned replies off stdio.
        ping_id = "oria-bridge-keepalive"

        async def keepalive():
            while True:
                await asyncio.sleep(15)
                await socket.send(json.dumps({"jsonrpc": "2.0", "id": ping_id, "method": "gateway.ping", "params": {}}))

        async def forward_output():
            async for frame in socket:
                message = json.loads(frame)
                if isinstance(message, dict) and message.get("id") == ping_id and "method" not in message:
                    continue
                output.write(json.dumps(message, separators=(",", ":")) + "\n")
                output.flush()
                params = message.get("params") if isinstance(message, dict) else None
                if isinstance(params, dict) and params.get("type") == "gateway.ready":
                    _startup.mark("gateway_ready")

        threading.Thread(target=read_input, name="newcc-gateway-stdin", daemon=True).start()
        tasks = [asyncio.create_task(coro) for coro in (forward_input(), forward_output(), keepalive())]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


def bootstrap(*, discover_only=False):
    from oria_core_constants import get_oria_core_home
    from oria_core_cli.gateway_runtime import discover_gateway_endpoint

    home = get_oria_core_home().resolve()
    observed = (discover_gateway_endpoint(home, timeout=2) if discover_only else
                ensure_gateway_runtime(home, timeout=45, idle_exit=False))
    endpoint = observed.endpoint
    if observed.state != "ready" or endpoint is None:
        raise RuntimeError(f"Gateway {observed.state}: {observed.reason_code or 'not_ready'}")
    ticket = _session_ticket(home, endpoint, scope="host")
    url, _ = gateway_ws_target(endpoint, ticket)
    return {"ws_url": url, "ticket": ticket, "api_origin": endpoint.api_origin,
            "pid": endpoint.pid, "instance_id": endpoint.instance_id,
            "native_http": "native-http-v1" in endpoint.capabilities}


def http_ticket(instance_id, profile):
    """Mint one profile-bound HTTP grant on the existing owner's private control channel."""
    from oria_core_constants import PROFILE_ID_RE, get_oria_core_home
    from oria_core_cli.gateway_runtime import discover_gateway_endpoint

    home = get_oria_core_home().resolve()
    if profile not in ("", "current", "default"):
        if not PROFILE_ID_RE.fullmatch(profile):
            raise ValueError("Invalid Oria Core profile")
        home = (home / "profiles" / profile).resolve()
    # Desktop startup also hydrates the model and skill catalogs. Allow a busy
    # owner time to answer within the ten-second helper deadline. Never mint
    # against a different owner or turn an uncertain result into a fallback.
    observed = discover_gateway_endpoint(home, timeout=5)
    endpoint = observed.endpoint
    if profile not in ("", "current", "default") and observed.state == "absent":
        return None  # This profile has no HTTP owner.
    if observed.state != "ready" or endpoint is None or endpoint.instance_id != instance_id:
        raise RuntimeError("Gateway HTTP owner changed or is unavailable")
    return _session_ticket(home, endpoint, purpose="native-http")


def main():
    # Bootstrap diagnostics must never corrupt the Electron JSON-RPC pipe.
    output = sys.stdout
    with contextlib.redirect_stdout(sys.stderr):
        if sys.argv[1:2] == ["--bootstrap-only"]:
            result = bootstrap(discover_only="--discover-only" in sys.argv)
        elif sys.argv[1:2] == ["--http-ticket"]:
            result = http_ticket(*sys.argv[2:])
        else:
            import asyncio
            asyncio.run(_serve(output, discover_only="--discover-only" in sys.argv[1:]))
            return
    print(json.dumps(result), file=output, flush=True)


if __name__ == "__main__":
    main()

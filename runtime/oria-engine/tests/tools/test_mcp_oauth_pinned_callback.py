"""A browser tab from a previous sign-in can redirect to the next attempt's pinned port."""

import asyncio
import logging
from contextlib import closing
from http.client import HTTPConnection

import pytest

from tools import mcp_oauth
from tools.mcp_dashboard_oauth import DashboardOAuthFlow, dashboard_oauth_flow


def _get(port, path):
    with closing(HTTPConnection("127.0.0.1", port, timeout=5)) as conn:
        conn.request("GET", path)
        response = conn.getresponse()
        return response.status, response.read().decode()


@pytest.mark.asyncio
@pytest.mark.usefixtures("require_mcp_2_sdk")
@pytest.mark.parametrize("denied", [False, True])
async def test_only_current_dashboard_redirect_can_settle_pinned_waiter(tmp_path, caplog, denied):
    caplog.set_level(logging.DEBUG, logger=mcp_oauth.__name__)
    port = mcp_oauth._reserve_callback_port()
    flow = DashboardOAuthFlow("new", "x", "work", str(tmp_path), f"http://127.0.0.1:{port}/callback")
    with dashboard_oauth_flow(flow), mcp_oauth.force_interactive_oauth():
        await mcp_oauth._make_redirect_handler(port)("https://idp.example/authorize?state=current-nonce")
        waiter = asyncio.create_task(mcp_oauth._make_callback_waiter(port, timeout=5)())
        await asyncio.sleep(0)  # Bind before sending. The HTTP server runs on its own thread.
        # Send synchronously to hold the waiter's poll until even the duplicate has arrived.
        previous = "error=old-denial" if denied else "code=old-code"
        stale = [
            _get(port, f"/callback?{previous}&state=old-nonce"),
            _get(port, "/callback?error=missing-state"),
            _get(port, "/callback?code=bad&state=%C3%A9"),
            _get(port, "/other?code=bad&state=current-nonce"),
        ]
        terminal = "error=access_denied" if denied else "code=fresh&iss=https://idp.example"
        current = _get(port, f"/callback?{terminal}&state=current-nonce")
        duplicate = _get(port, "/callback?code=replay&state=current-nonce")
        if denied:
            with pytest.raises(RuntimeError, match="access_denied"):
                await waiter
        else:
            result = await waiter
            assert (result.code, result.state, result.iss) == ("fresh", "current-nonce", "https://idp.example")

    assert [status for status, _ in stale] == [400, 400, 400, 404]
    assert current[0] == 200 and duplicate[0] == 200
    output = caplog.text + "".join(body for _, body in [*stale, current, duplicate])
    for sensitive in ("current-nonce", "old-nonce", "old-code", "old-denial"):
        assert sensitive not in output

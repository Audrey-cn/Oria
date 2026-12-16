"""Exercise the GitHub device grant, dashboard staging and real SDK refresh offline."""
from __future__ import annotations

import asyncio
from types import SimpleNamespace
from urllib.parse import parse_qs

import pytest

from tools import mcp_oauth, mcp_oauth_device as device, mcp_oauth_manager, oria_direct_oauth
from tools.mcp_dashboard_oauth import DashboardOAuthFlow, dashboard_oauth_flow
from tools.mcp_tool import sdk_httpx

SERVER = "https://api.githubcopilot.com/mcp/readonly"
CODE_URL = "https://github.com/login/device/code"
TOKEN_URL = "https://github.com/login/oauth/access_token"
CONFIG = {"client_id": "Ov23liAbCdEf01234567", "flow": "device",
          "scope": "read:user", "token_endpoint_auth_method": "none"}
CODE = {"user_code": "ABCD-1234", "device_code": "fixture-device",
        "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 5}
TOKEN = {"access_token": "fixture-access", "token_type": "bearer", "scope": "read:user",
         "refresh_token": "fixture-refresh", "expires_in": 3600}


@pytest.fixture
def login(tmp_path, monkeypatch):
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    mcp_oauth_manager.reset_manager_for_tests()
    flow = DashboardOAuthFlow("id", "github", None, str(tmp_path), "http://127.0.0.1/callback")
    httpx = sdk_httpx()
    client = httpx.AsyncClient
    state = SimpleNamespace(flow=flow, httpx=httpx, replies=[], sent=[], elapsed=0)

    async def wait(seconds):
        state.elapsed += seconds

    def peer(request):
        state.sent.append((state.elapsed, request))
        reply = state.replies.pop(0)
        if callable(reply):
            reply = reply()
        if isinstance(reply, Exception):
            raise reply
        return reply if isinstance(reply, httpx.Response) else httpx.Response(200, json=reply)

    monkeypatch.setattr(device, "asyncio", SimpleNamespace(sleep=wait, wait_for=asyncio.wait_for))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: client(transport=httpx.MockTransport(peer), **kwargs))
    storage = mcp_oauth.OriaCoreTokenStorage("github")
    state.storage = storage

    def run():
        return asyncio.run(device.login_github_desktop("github", SERVER, CONFIG, flow))

    state.run = run
    with storage.dashboard_attempt(flow) as publish:
        state.publish = publish
        with dashboard_oauth_flow(flow):
            state.stage = mcp_oauth.OriaCoreTokenStorage("github")
            yield state
    mcp_oauth_manager.reset_manager_for_tests()


def test_pending_slow_down_network_timeout_then_stage_and_refresh(login, capsys):
    httpx = login.httpx
    login.replies.extend([CODE, {"error": "authorization_pending"}, {"error": "slow_down", "interval": 12},
                          httpx.ReadTimeout("fixture-device"), TOKEN])
    login.run()
    assert login.flow.snapshot()["user_code"] == CODE["user_code"]
    assert login.flow.snapshot()["authorization_url"] == CODE["verification_uri"]
    assert [t for t, _ in login.sent] == [0, 5, 10, 22, 46]
    for index, (_, request) in enumerate(login.sent):
        assert request.method == "POST" and "authorization" not in request.headers
        assert request.headers["accept"] == "application/json"
        assert str(request.url) == (TOKEN_URL if index else CODE_URL)
        expected = ({"device_code": [CODE["device_code"]], "grant_type": [device.DEVICE_GRANT]}
                    if index else {"scope": ["read:user"]})
        assert parse_qs(request.content.decode()) == {"client_id": [CONFIG["client_id"]], **expected}
    assert not login.storage.has_cached_tokens()
    assert login.stage.has_cached_tokens()
    assert str(login.stage.load_oauth_metadata().token_endpoint) == TOKEN_URL
    assert asyncio.run(login.stage.get_tokens()).access_token == TOKEN["access_token"]
    assert login.stage.loaded_issuer == "https://github.com/login/oauth"
    with login.publish():
        pass
    with dashboard_oauth_flow(None):
        # Expire the published pair before constructing a new provider.
        tokens = asyncio.run(login.storage.get_tokens())
        tokens.expires_in = 0
        asyncio.run(login.storage.set_tokens(tokens))
        provider = mcp_oauth_manager.get_manager().get_or_build_provider("github", SERVER, CONFIG)
        login.replies.extend([{"access_token": "rotated", "token_type": "bearer"}, {"ok": True}])

        async def probe():
            async with httpx.AsyncClient(auth=provider) as client:
                assert (await client.post(SERVER)).status_code == 200

        asyncio.run(probe())
    refresh, resource = (request for _, request in login.sent[-2:])
    assert str(refresh.url) == TOKEN_URL and refresh.headers["accept"] == "application/json"
    assert parse_qs(refresh.content.decode()) == {"client_id": [CONFIG["client_id"]],
                                                  "grant_type": ["refresh_token"],
                                                  "refresh_token": ["fixture-refresh"]}
    assert str(resource.url) == SERVER and resource.headers["authorization"] == "Bearer rotated"
    saved = asyncio.run(login.storage.get_tokens())
    assert saved.scope == "read:user" and saved.refresh_token == "fixture-refresh"
    assert device.DEVICE_GRANT in asyncio.run(login.storage.get_client_info()).grant_types
    output = "".join(capsys.readouterr())
    assert all(value not in output for value in ["fixture-", CODE["user_code"], CODE["verification_uri"]])


@pytest.mark.parametrize(("replies", "reason"), [
    ([{**CODE, "verification_uri": "https://github.com/login/device?next=fixture-device"}], "verification URI"),
    ([{**CODE, "verification_uri": "https://github.com.example.org/login/device"}], "verification URI"),
    ([{**CODE, "expires_in": 4}], "expired_token"),
    ([{**CODE, "user_code": "fixture-device"}], "Invalid GitHub"),
    ([{**CODE, "interval": "fixture-device"}], "Invalid GitHub"),
    ([CODE, {**TOKEN, "scope": "read:user,repo"}], "invalid_scope"),
    ([CODE, {**TOKEN, "scope": None}], "invalid_scope"),
    ([CODE, {**TOKEN, "access_token": "fixture-access\r\n"}], "Invalid GitHub"),
    ([CODE, {**TOKEN, "token_type": "fixture-access"}], "Invalid GitHub"),
    ([{"error": "device_flow_disabled"}], "device_flow_disabled"),
    ([CODE, {"error": "access_denied", "error_description": "fixture-device"}], "access_denied"),
    ([CODE, {"error": "expired_token"}], "expired_token"),
    ([CODE, {"error": "fixture-device"}], "rejected"),
])
def test_refusal_never_writes_or_leaks(login, replies, reason):
    login.replies.extend(replies)
    with pytest.raises(RuntimeError, match=reason) as error:
        login.run()
    assert "fixture-" not in str(error.value)
    assert not login.stage.has_cached_tokens()
    assert asyncio.run(login.stage.get_client_info()) is None
    assert login.stage.load_oauth_metadata() is None
    if "verification" in reason:
        assert not login.flow.snapshot().get("user_code")


def test_cancel_during_poll_drops_approved_tokens(login):
    def cancelled():
        login.flow.mark_error("cancelled", cancelled=True)
        return TOKEN

    login.replies.extend([CODE, cancelled])
    with pytest.raises(RuntimeError, match="cancelled"):
        login.run()
    assert not login.stage.has_cached_tokens()


def test_redirect_rejected_without_following(login):
    login.replies.extend([CODE, login.httpx.Response(307, headers={"location": "/other"})])
    with pytest.raises(RuntimeError, match="failed"):
        login.run()
    assert len(login.sent) == 2
    assert not login.stage.has_cached_tokens()


@pytest.mark.parametrize("overrides", [{"scope": "repo"}, {"client_id": "Iv23liAbCdEf01234567"},
                                       {"client_id": "ov23liabcdef01234567"}, {"client_secret": "${MISSING}"},
                                       {"flow": "browser", "client_secret": "${MISSING}"}, {"flow": "browser"}])
def test_only_explicit_public_device_client_can_omit_secret(overrides):
    with pytest.raises(ValueError):
        oria_direct_oauth.validate_credentials(SERVER, {**CONFIG, **overrides})


def test_no_device_authorization_from_cli_or_without_active_attempt(login):
    with dashboard_oauth_flow(None), pytest.raises(RuntimeError):
        login.run()
    with pytest.raises(RuntimeError):
        asyncio.run(device.login_device("github", SERVER, CONFIG))
    assert not login.sent


@pytest.mark.parametrize("fault", ["redirect", "scope", "challenge", "missing", "client", "wrong_url"])
def test_refuse_redirects_scope_escalation_and_background_sign_in(login, fault):
    httpx = login.httpx
    if fault != "missing":
        login.replies.extend([CODE, TOKEN])
        login.run()
    if fault == "redirect":
        login.replies.append(httpx.Response(307, headers={"location": "/redirected"}))
    elif fault == "scope":
        login.replies.append({**TOKEN, "access_token": "broader", "scope": "repo"})
    elif fault == "challenge":
        login.replies.append(httpx.Response(401))
    config = {**CONFIG, "client_id": "0123456789abcdefabcd"} if fault == "client" else CONFIG
    provider = mcp_oauth_manager.get_manager().get_or_build_provider("github", SERVER, config)

    async def probe():
        if fault in ("redirect", "scope"):
            await provider._initialize()
            provider.context.token_expiry_time = 1
        async with httpx.AsyncClient(auth=provider) as client:
            await client.post("https://example.org" if fault == "wrong_url" else SERVER)

    login.sent.clear()
    with pytest.raises(RuntimeError):
        asyncio.run(probe())
    expected = {"redirect": [TOKEN_URL], "scope": [TOKEN_URL], "challenge": [SERVER]}
    assert [str(req.url) for _, req in login.sent] == expected.get(fault, [])
    if fault != "missing":
        assert asyncio.run(login.stage.get_tokens()).access_token == TOKEN["access_token"]

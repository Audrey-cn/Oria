"""Offline QQ portal exchanges with real session keys and authenticated ciphertext."""

from __future__ import annotations

import asyncio
import base64
from functools import partial
import json
import os
import sys
from unittest.mock import AsyncMock, Mock, call

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
import httpx
import pytest

from plugins.platforms.qqbot import adapter, constants
from tui_gateway import messaging_onboarding as setup
from tui_gateway import qqbot_onboarding as qq

pytestmark = pytest.mark.asyncio

TASK = "fixture_QQ-1234"
LINK = f"https://q.qq.com/qqbot/openclaw/connect.html?task_id={TASK}&_wv=2&source=oria"
SECRET = "private-fixture-value"
CREATE = {"retcode": 0, "data": {"task_id": TASK}}


def _complete(key, secret=SECRET, **overrides):
    nonce = os.urandom(12)
    cipher = AESGCM(base64.b64decode(key)).encrypt(nonce, secret.encode(), None)
    return {
        "retcode": 0,
        "data": {
            "status": 2,
            "bot_appid": 123456789,
            "bot_encrypt_secret": base64.b64encode(nonce + cipher).decode(),
            **overrides,
        },
    }


@pytest.mark.parametrize("owner", ["qq_user-123", None])
async def test_register_with_qq_portal_only(monkeypatch, caplog, capsys, owner):
    monkeypatch.setattr(constants, "PORTAL_HOST", "other.invalid")
    monkeypatch.setattr(constants, "ONBOARD_POLL_INTERVAL", 0)
    seen = []
    publish, limit = Mock(), Mock()

    def portal(request):
        seen.append(request)
        if len(seen) == 1:
            return httpx.Response(200, json=CREATE)
        if len(seen) == 2:
            raise httpx.ReadTimeout(SECRET)
        if len(seen) <= 4:
            data = {"retcode": 0, "data": {"status": len(seen) - 3}}
        else:
            data = _complete(json.loads(seen[0].content)["key"])
            if owner:
                data["data"]["user_openid"] = owner
        return httpx.Response(200, json=data)

    async with httpx.MockTransport(portal) as transport:
        await qq.register(
            partial(setup._request, transport), publish, limit, setup._checked
        )

    assert [str(req.url) for req in seen] == [
        "https://q.qq.com/lite/create_bind_task",
        *(["https://q.qq.com/lite/poll_bind_result"] * 4),
    ]
    for req in seen:
        assert req.method == "POST"
        assert (
            req.headers["accept"] == req.headers["content-type"] == "application/json"
        )
        assert "Oria" in req.headers["user-agent"]
    create = json.loads(seen[0].content)
    assert list(create) == ["key"]
    assert len(base64.b64decode(create["key"], validate=True)) == 32
    assert all(json.loads(req.content) == {"task_id": TASK} for req in seen[1:])
    fields = {"app_id": "123456789", "client_secret": SECRET}
    identity = fields["app_id"]
    if owner:
        fields["allowed_users"] = owner
        identity += "/" + owner
    limit.assert_called_once_with(600)
    assert publish.call_args_list == [
        call("waiting", url=LINK),
        call("ready", identity=identity, fields=fields),
    ]
    output = caplog.text + str(capsys.readouterr())
    assert all(value not in output for value in (TASK, SECRET, create["key"]))


async def test_expired_does_not_start_another_binding():
    request = AsyncMock(side_effect=[CREATE, {"retcode": 0, "data": {"status": 3}}])
    publish = Mock()
    await qq.register(request, publish, Mock(), setup._checked)
    assert publish.call_args_list == [call("waiting", url=LINK), call("expired")]
    assert request.await_count == 2


async def test_portal_redirect_never_forwards_bind_key():
    seen = []
    publish = Mock()

    def redirect(request):
        seen.append(request)
        return httpx.Response(
            307, headers={"Location": "https://other.invalid/" + SECRET}
        )

    async with httpx.MockTransport(redirect) as transport:
        with pytest.raises(ValueError) as failure:
            await qq.register(
                partial(setup._request, transport), publish, Mock(), setup._checked
            )
    assert SECRET not in str(failure.value)
    assert [req.url.host for req in seen] == ["q.qq.com"]
    publish.assert_not_called()


async def test_reflected_url_safe_key_cannot_become_task_id():
    async def request(url, *, headers, body):
        reflected = (
            base64.urlsafe_b64encode(base64.b64decode(body["key"])).decode().rstrip("=")
        )
        return {"retcode": 0, "data": {"task_id": reflected}}

    publish = Mock()
    with pytest.raises(ValueError):
        await qq.register(request, publish, Mock(), setup._checked)
    publish.assert_not_called()


async def test_cancel_while_polling():
    polling = asyncio.Event()
    publish = Mock()

    async def request(url, *, headers, body):
        if "key" in body:
            return CREATE
        polling.set()
        await asyncio.Future()

    task = asyncio.create_task(qq.register(request, publish, Mock(), setup._checked))
    await asyncio.wait_for(polling.wait(), timeout=5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    publish.assert_called_once_with("waiting", url=LINK)


@pytest.mark.parametrize("missing", ["cryptography", "aiohttp", "httpx"])
async def test_missing_dependency_before_registration(monkeypatch, missing):
    if missing == "cryptography":
        monkeypatch.setitem(
            sys.modules, "cryptography.hazmat.primitives.ciphers.aead", None
        )
    else:
        monkeypatch.setattr(adapter, missing.upper() + "_AVAILABLE", False)
    request, publish = AsyncMock(), Mock()
    assert not qq.available()
    with pytest.raises(ValueError):
        await qq.register(request, publish, Mock(), setup._checked)
    request.assert_not_awaited()
    publish.assert_not_called()


@pytest.mark.parametrize(
    "response",
    [
        TimeoutError(SECRET),
        {"retcode": 1, "msg": SECRET},
        {"retcode": False, "data": CREATE["data"]},
        {"retcode": 0, "data": []},
        {"retcode": 0, "data": {}},
        {"retcode": 0, "data": {"task_id": TASK + "&extra=1"}},
        {"retcode": 0, "data": {"task_id": "%26source%3Dother"}},
        {"retcode": 0, "data": {"task_id": "x" * 257}},
    ],
)
async def test_invalid_create_response_cannot_publish_qr(response, caplog):
    request, publish = AsyncMock(side_effect=[response]), Mock()
    with pytest.raises(ValueError) as failure:
        await qq.register(request, publish, Mock(), setup._checked)
    assert SECRET not in str(failure.value) + caplog.text
    publish.assert_not_called()
    assert request.await_count == 1


@pytest.mark.parametrize(
    "overrides",
    [
        {"status": 4},
        {"status": 2.0},
        {"task_id": "other"},
        {"bot_appid": "01"},
        {"bot_appid": "app/owner"},
        {"user_openid": "user,another"},
        {"user_openid": "*"},
        {"user_openid": SECRET},
        {"bot_encrypt_secret": "A" * 96},
        {"bot_encrypt_secret": "A" * 95},
        {"secret": "line1-secret\nline2-secret"},
    ],
)
async def test_invalid_bind_result_never_releases_fields(overrides, caplog):
    publish = Mock()
    key = None

    async def request(url, *, headers, body):
        nonlocal key
        if "key" in body:
            key = body["key"]
            return CREATE
        return _complete(key, **overrides)

    with pytest.raises(ValueError) as failure:
        await qq.register(request, publish, Mock(), setup._checked)
    assert all(value not in str(failure.value) + caplog.text for value in (SECRET, key))
    publish.assert_called_once_with("waiting", url=LINK)

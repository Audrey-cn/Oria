"""Offline QR registration contracts with the desktop transport and a fake provider."""

import asyncio
from functools import partial
import json
import logging
from types import SimpleNamespace

import httpx
import pytest

from tui_gateway import enterprise_onboarding as bots
from tui_gateway import messaging_onboarding as setup

_DING = "https://oapi.dingtalk.com/app/registration"
_DING_QR = "https://open-dev.dingtalk.com/openapp/registration/openClaw?user_code="
_NONCE = "sample-nonce"
_DEVICE = "sample-device-code"
_INIT = {"errcode": 0, "nonce": _NONCE}
_BEGIN = {
    "errcode": 0,
    "device_code": _DEVICE,
    "verification_uri_complete": _DING_QR + "ABCD-1234",
    "user_code": "ABCD-1234",
    "expires_in": 90,
    "interval": 1,
}
_SECRET = "credential-only-on-server"
_DING_OK = {
    "errcode": 0,
    "status": "SUCCESS",
    "client_id": "ding_example",
    "client_secret": _SECRET,
}
_WECOM = "https://work.weixin.qq.com/ai/qc"
_CODE = "sample-shortcode"
_WECOM_QR = f"{_WECOM}/c?s={_CODE}"
_ISSUE = {"data": {"scode": _CODE, "auth_url": _WECOM_QR}}
_INFO = {"botid": "aibot-example", "secret": _SECRET}


@pytest.fixture
def session(monkeypatch, caplog):
    caplog.set_level(logging.INFO)
    calls, events, expiry, pauses = [], [], [], []

    async def sleep(seconds):
        pauses.append(seconds)

    monkeypatch.setattr(bots, "asyncio", SimpleNamespace(sleep=sleep))

    def publish(status, **kwargs):
        events.append((status, kwargs))

    def run(register, *responses):
        replies = iter(responses)

        def handler(request):
            calls.append(
                (
                    request.method,
                    str(request.url),
                    json.loads(request.content or b"null"),
                )
            )
            reply = next(replies)
            if isinstance(reply, Exception):
                raise reply
            if isinstance(reply, httpx.Response):
                return reply
            return httpx.Response(200, json=reply)

        async def execute():
            async with httpx.MockTransport(handler) as transport:
                await register(
                    partial(setup._request, transport),
                    publish,
                    expiry.append,
                    setup._checked,
                )

        asyncio.run(execute())

    yield SimpleNamespace(
        run=run, calls=calls, events=events, expiry=expiry, pauses=pauses
    )
    for sensitive in (_NONCE, _DEVICE, _SECRET, _CODE):
        assert sensitive not in caplog.text
    for _, payload in events:
        public = {k: v for k, v in payload.items() if k != "fields"}
        for sensitive in (_NONCE, _DEVICE, _SECRET):
            assert sensitive not in json.dumps(public)


@pytest.mark.parametrize("source", ["", "&source=openClaw", "&source=DING_DWS_CLAW"])
def test_dingtalk_pinned_device_flow(session, monkeypatch, source):
    monkeypatch.setenv("DINGTALK_REGISTRATION_BASE_URL", "https://other.invalid")
    monkeypatch.setenv("DINGTALK_REGISTRATION_SOURCE", "not-our-template")
    link = _BEGIN["verification_uri_complete"] + source
    session.run(
        bots.dingtalk,
        _INIT,
        {**_BEGIN, "verification_uri_complete": link},
        httpx.ReadTimeout(_SECRET),
        {"errcode": 0, "status": "WAITING"},
        _DING_OK,
    )
    assert (
        session.calls
        == [
            ("POST", f"{_DING}/init", {"source": "openClaw"}),
            ("POST", f"{_DING}/begin", {"nonce": _NONCE}),
        ]
        + [("POST", f"{_DING}/poll", {"device_code": _DEVICE})] * 3
    )
    assert session.expiry == [90]
    assert session.pauses == [2, 2, 2]
    assert session.events == [
        ("waiting", {"url": link}),
        (
            "ready",
            {
                "identity": "ding_example",
                "fields": {"client_id": "ding_example", "client_secret": _SECRET},
            },
        ),
    ]


@pytest.mark.parametrize(
    "key,flags,interim",
    [
        ("botid", "", "pending"),
        ("bot_id", "&for_native=true", "scaned"),
        ("botid", "&hide_more_btn=true&for_native=true", "scanned"),
        ("botid", "&hide_more_btn=1&for_native=1", "wait"),
    ],
)
def test_wecom_pinned_console_flow(session, key, flags, interim):
    link = _WECOM_QR + flags
    info = {key: "aibot-example", "secret": _SECRET}
    session.run(
        bots.wecom,
        {"data": {"scode": _CODE, "auth_url": link}},
        {"data": {"status": "init"}},
        httpx.ReadTimeout(_SECRET),
        {"data": {"status": interim}},
        {"data": {"status": "success", "bot_info": info}},
    )
    assert (
        session.calls
        == [("GET", f"{_WECOM}/generate?source=oria", None)]
        + [("GET", f"{_WECOM}/query_result?scode={_CODE}", None)] * 4
    )
    assert session.expiry == [300]
    assert session.pauses == [3, 3, 3]
    assert session.events == [
        ("waiting", {"url": link}),
        (
            "ready",
            {
                "identity": "aibot-example",
                "fields": {"bot_id": "aibot-example", "secret": _SECRET},
            },
        ),
    ]


@pytest.mark.parametrize(
    "register,begin,expired",
    [
        (bots.dingtalk, [_INIT, _BEGIN], {"errcode": 0, "status": "EXPIRED"}),
        (bots.wecom, [_ISSUE], {"data": {"status": "expired"}}),
    ],
)
def test_provider_expiry_ends_polling(session, register, begin, expired):
    session.run(register, *begin, expired)
    assert session.events[-1] == ("expired", {})


@pytest.mark.parametrize(
    "register,begin", [(bots.dingtalk, [_INIT, _BEGIN]), (bots.wecom, [_ISSUE])]
)
def test_cancel_during_poll_discards_session(session, register, begin):
    async def run():
        polling = asyncio.Event()
        replies = iter(begin)

        async def request(url, **options):
            reply = next(replies, None)
            if reply is not None:
                return reply
            polling.set()
            await asyncio.Event().wait()

        task = asyncio.create_task(
            register(
                request,
                lambda s, **kw: session.events.append((s, kw)),
                session.expiry.append,
                setup._checked,
            )
        )
        await asyncio.wait_for(polling.wait(), timeout=5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(run())
    assert [s for s, _ in session.events] == ["waiting"]


@pytest.mark.parametrize(
    "register",
    [bots.dingtalk, bots.wecom],
)
@pytest.mark.parametrize(
    "tamper",
    [
        lambda url: url.replace("https:", "http:"),
        lambda url: url.replace("https://", "https://user@"),
        lambda url: url.replace(".com/", ".com.invalid/"),
        lambda url: url.replace(".com/", ".com:443/"),
        lambda url: url.replace(".com/", ".com/other/"),
        lambda url: url + "#fragment",
        lambda url: url + "&client_secret=" + _SECRET,
        lambda url: url + "&source=other",
        lambda url: url + "%26redirect=attacker",
        lambda url: url + "\n",
        lambda url: url + "&" + url.partition("?")[2],
    ],
)
def test_untrusted_url_is_never_published_or_polled(session, register, tamper):
    if register == bots.dingtalk:
        page = {
            "verification_uri_complete": tamper(_BEGIN["verification_uri_complete"])
        }
        replies = [_INIT, {**_BEGIN, **page}]
    else:
        replies = [{"data": {"scode": _CODE, "auth_url": tamper(_WECOM_QR)}}]
    with pytest.raises(ValueError) as exc:
        session.run(register, *replies)
    assert _SECRET not in str(exc.value)
    assert not session.events
    assert len(session.calls) == len(replies)


@pytest.mark.parametrize(
    "register,replies",
    [
        (bots.dingtalk, [{"errcode": 1, "errmsg": _SECRET}]),
        (bots.dingtalk, [{"errcode": False, "nonce": _NONCE}]),
        (bots.dingtalk, [{**_INIT, "nonce": None}]),
        (bots.dingtalk, [_INIT, {**_BEGIN, "user_code": "different"}]),
        (bots.dingtalk, [_INIT, {**_BEGIN, "device_code": _BEGIN["user_code"]}]),
        (bots.dingtalk, [_INIT, {**_BEGIN, "expires_in": -1}]),
        (bots.dingtalk, [_INIT, {**_BEGIN, "interval": True}]),
        (bots.wecom, [{"errcode": 1, "errmsg": _SECRET, **_ISSUE}]),
        (bots.wecom, [{"data": {"scode": "different", "auth_url": _WECOM_QR}}]),
        (bots.wecom, [{"data": {"scode": "a&b=evil", "auth_url": _WECOM_QR}}]),
        (bots.wecom, [{"data": []}]),
        (bots.wecom, [httpx.Response(302, headers={"Location": _WECOM_QR})]),
    ],
)
def test_bad_registration_stops_before_qr(session, register, replies):
    with pytest.raises(ValueError) as exc:
        session.run(register, *replies)
    assert not session.events
    assert _SECRET not in str(exc.value)


@pytest.mark.parametrize(
    "bad",
    [
        {"errcode": -1, "errmsg": _SECRET},
        {"status": "FAIL", "fail_reason": _SECRET},
        {"status": "unknown"},
        {"client_id": "*"},
        {"client_id": _DEVICE},
        {"client_id": "app-" + _SECRET},
        {"client_secret": "short"},
        {"client_secret": _SECRET + "\nDINGTALK_ALLOW_ALL_USERS=true"},
    ],
)
def test_dingtalk_refuses_invalid_success_or_denial(session, bad):
    with pytest.raises(ValueError) as exc:
        session.run(bots.dingtalk, _INIT, _BEGIN, {**_DING_OK, **bad})
    assert _SECRET not in str(exc.value)
    assert [s for s, _ in session.events] == ["waiting"]


@pytest.mark.parametrize(
    "bad",
    [
        {"status": "failed", "errmsg": _SECRET},
        {"status": "unknown"},
        {"bot_info": None},
        {"bot_info": {"bot_id": "aibot-example"}},
        {"bot_info": {**_INFO, "bot_id": "another-bot"}},
        {"bot_info": {**_INFO, "botid": _CODE}},
        {"bot_info": {**_INFO, "botid": _SECRET}},
        {"bot_info": {**_INFO, "secret": _SECRET + "\nWECOM_ALLOWED_USERS=*"}},
    ],
)
def test_wecom_refuses_invalid_success_or_denial(session, bad):
    result = {"status": "success", "bot_info": _INFO, **bad}
    with pytest.raises(ValueError) as exc:
        session.run(bots.wecom, _ISSUE, {"data": result})
    assert _SECRET not in str(exc.value)
    assert [s for s, _ in session.events] == ["waiting"]

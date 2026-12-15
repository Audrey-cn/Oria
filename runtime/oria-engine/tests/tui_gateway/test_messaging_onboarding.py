"""Offline desktop onboarding, using real gateway dispatch and real isolated profile writes."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest

from tui_gateway import messaging_onboarding as setup
from tui_gateway import server

TOKEN = "123456789:" + "t" * 35
POLL = "private-poll-token"
START = {
    "deep_link": "https://t.me/newbot/HermesSetupBot/oria_pairing_bot?name=Oria",
    "poll_token": POLL,
    "pairing_id": "p_abc",
}
READY = {"status": "ready", "token": TOKEN, "owner_user_id": 318}
WX_URL = "https://liteapp.weixin.qq.com/q/abc"
WX_READY = {
    "status": "confirmed",
    "ilink_bot_id": "fixture@im.bot",
    "bot_token": "wx-private",
    "baseurl": "https://ilinkai.weixin.qq.com/",
}


@pytest.fixture
def profiles(tmp_path, monkeypatch):
    default = tmp_path / "core"
    for home in (
        default,
        default / "profiles" / "work",
        default / "profiles" / "other",
    ):
        home.mkdir(parents=True)
        (home / ".env").write_text("OTHER_KEY=unrelated\n")
        (home / "config.yaml").write_text("{}\n")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(default))

    async def no_network(*args, **kwargs):
        raise AssertionError("Unexpected provider request")

    monkeypatch.setattr(setup, "_request", no_network)
    yield default
    for item in list(setup._sessions.values()):
        setup._forget(item)


def rpc(action, platform="telegram", **params):
    response = server.handle_request(
        {
            "id": 1,
            "method": "messaging.onboarding",
            "params": {
                "profile": "work",
                "platform": platform,
                "key": "b" * 32,
                "action": action,
                **params,
            },
        }
    )
    assert all(
        secret not in json.dumps(response) for secret in (TOKEN, POLL, "wx-private")
    )
    return response


def wait_for(status, platform="telegram"):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        result = rpc("status", platform)["result"]
        if result["status"] == status:
            return result
        assert result["status"] in ("starting", "waiting", "scanned")
        time.sleep(0.05)
    pytest.fail("Login did not reach requested status")


def scripted(monkeypatch, steps):
    responses = iter(steps)
    calls = []

    async def request(client, url, **kwargs):
        calls.append((url, kwargs))
        return next(responses)

    monkeypatch.setattr(setup, "_request", request)
    return calls


def test_telegram_explicit_apply_owner_and_profile_binding(profiles, monkeypatch):
    env = profiles / "profiles/work/.env"
    calls = scripted(monkeypatch, [START, READY])
    assert rpc("start")["result"]["status"] == "starting"
    assert wait_for("waiting")["url"] == START["deep_link"]
    assert rpc("apply").get("error")
    assert rpc("cancel", profile="other").get("error")
    assert rpc("status", platform="weixin").get("error")
    assert rpc("apply", key="e" * 32)["result"]["status"] == "expired"
    assert wait_for("ready")["identity"] == "318"
    assert calls[1][1]["headers"]["Authorization"] == f"Bearer {POLL}"
    assert "TELEGRAM_" not in env.read_text()
    assert rpc("apply")["result"]["status"] == "saved"
    assert "TELEGRAM_ALLOWED_USERS=318" in env.read_text()
    assert TOKEN in env.read_text()
    assert TOKEN not in (profiles / ".env").read_text()
    assert TOKEN not in (profiles / "profiles/other/.env").read_text()
    assert rpc("apply")["result"]["status"] == "expired"
    assert rpc("start").get("error")


def test_weixin_redirect_and_explicit_save_preserve_access(profiles, monkeypatch):
    env = profiles / "profiles/work/.env"
    env.write_text("WEIXIN_DM_POLICY=disabled\nWEIXIN_ALLOWED_USERS=old@im.wechat\n")
    calls = scripted(
        monkeypatch,
        [
            {"qrcode": "temporary-token", "qrcode_img_content": WX_URL},
            {
                "status": "scaned_but_redirect",
                "redirect_host": "ilinkai2.weixin.qq.com",
            },
            WX_READY,
        ],
    )
    assert rpc("start", "weixin")["result"]["status"] == "starting"
    assert wait_for("waiting", "weixin")["url"] == WX_URL
    assert wait_for("scanned", "weixin")["url"] == ""
    assert wait_for("ready", "weixin")["identity"] == "fixture@im.bot"
    assert calls[-1][0].startswith("https://ilinkai2.weixin.qq.com/")
    assert "WEIXIN_TOKEN" not in env.read_text()
    assert rpc("apply", "weixin")["result"]["status"] == "saved"
    assert "WEIXIN_DM_POLICY=disabled" in env.read_text()
    assert "WEIXIN_ALLOWED_USERS=old@im.wechat" in env.read_text()
    assert "WEIXIN_TOKEN=wx-private" in env.read_text()
    assert "WEIXIN_ACCOUNT_ID=fixture@im.bot" in env.read_text()
    assert not (env.parent / "weixin/accounts").exists()


def test_invalid_qr_and_error_never_surface_provider_data(
    profiles, monkeypatch, caplog
):
    scripted(monkeypatch, [{**START, "deep_link": "https://t.me@evil.invalid/"}])
    rpc("start")
    assert wait_for("failed")["status"] == "failed"

    async def broken(*args, **kwargs):
        raise ValueError(TOKEN)

    monkeypatch.setattr(setup, "_request", broken)
    rpc("start")
    assert wait_for("failed")["status"] == "failed"
    assert TOKEN not in caplog.text
    assert "TELEGRAM_" not in (profiles / "profiles/work/.env").read_text()


def test_rejects_untrusted_weixin_redirect(profiles, monkeypatch):
    calls = scripted(
        monkeypatch,
        [
            {"qrcode": "abc", "qrcode_img_content": WX_URL},
            {
                "status": "scaned_but_redirect",
                "redirect_host": "ilinkai.weixin.qq.com.evil.invalid",
            },
        ],
    )
    rpc("start", "weixin")
    wait_for("failed", "weixin")
    assert len(calls) == 2


def test_cancel_and_expire_invalidate_pending_auth(profiles, monkeypatch):
    scripted(monkeypatch, [START, READY])
    rpc("start")
    wait_for("waiting")
    assert rpc("cancel")["result"]["status"] == "cancelled"
    assert rpc("apply")["result"]["status"] == "expired"
    scripted(monkeypatch, [START])
    rpc("start")
    wait_for("waiting")
    setup._sessions["b" * 32].until = 0
    assert rpc("apply")["result"]["status"] == "expired"
    assert not setup._sessions


@pytest.mark.parametrize("conflict", [False, True])
def test_recheck_before_save_and_retain_allowlist(profiles, monkeypatch, conflict):
    env = profiles / "profiles/work/.env"
    env.write_text("TELEGRAM_ALLOWED_USERS=42\n")
    monkeypatch.setattr(
        setup,
        "_worker",
        lambda session: setup._publish(
            session, "ready", identity="318", fields={"bot_token": TOKEN}
        ),
    )
    assert rpc("start")["result"]["status"] == "starting"
    wait_for("ready")
    if conflict:
        env.write_text("TELEGRAM_BOT_TOKEN=other\n")
        assert rpc("apply").get("error")
        assert env.read_text() == "TELEGRAM_BOT_TOKEN=other\n"
    else:
        assert rpc("apply")["result"]["status"] == "saved"
        assert "TELEGRAM_ALLOWED_USERS=42" in env.read_text()
        assert TOKEN in env.read_text()


def test_reject_bad_scope_before_login(profiles):
    for params in [
        {"key": "xyz"},
        {"other": True},
        {"profile": "Work"},
        {"platform": "whatsapp_cloud"},
    ]:
        assert rpc("start", **params).get("error")
    assert not setup._sessions


def test_read_only_profile_never_issues_a_login_or_partial_write(profiles, monkeypatch):
    from oria_core_cli import config

    monkeypatch.setattr(
        config,
        "env_write_refusal",
        lambda key, action: "Managed" if key == "TELEGRAM_BOT_TOKEN" else None,
    )
    assert rpc("start").get("error")
    assert not setup._sessions
    assert (profiles / "profiles/work/.env").read_text() == "OTHER_KEY=unrelated\n"


def test_transport_never_follows_redirect_or_logs_login_code(caplog):
    import asyncio
    import httpx

    async def run():
        calls = []

        def handler(request):
            calls.append(request.method)
            if request.method == "POST":
                return httpx.Response(201, json={"ok": True})
            return httpx.Response(302, headers={"Location": "https://other.invalid/"})

        async with httpx.MockTransport(handler) as transport:
            url = "https://example.invalid/path?code=private-id"
            assert await setup._request(transport, url, body={"fixture": True}) == {
                "ok": True
            }
            with pytest.raises(ValueError):
                await setup._request(transport, url)
        assert calls == ["POST", "GET"]

    asyncio.run(run())
    assert "private-id" not in caplog.text


FS_BEGIN = {
    "verification_uri_complete": "https://open.feishu.cn/page/launcher?user_code=ABCD-1234",
    "user_code": "ABCD-1234",
    "device_code": "temporary.device.code",
    "expire_in": 60,
}
FS_READY = {
    "client_id": "cli_example123",
    "client_secret": "private-secret-123456",
    "user_info": {"tenant_brand": "feishu", "open_id": "ou_example123"},
}


@pytest.mark.parametrize("brand", ["feishu", "lark"])
def test_feishu_consent_scope_and_real_gateway_settings(
    profiles, monkeypatch, caplog, brand
):
    from gateway.config import Platform, load_gateway_config
    from plugins.platforms.feishu.adapter import FeishuAdapter

    env = profiles / "profiles/work/.env"
    monkeypatch.setenv("FEISHU_APP_ID", "default-only")
    catalog = setup.messaging.list_messaging_platforms("work")
    item = next(row for row in catalog["platforms"] if row["id"] == "feishu")
    assert item.get("qr_available") is True
    responses = [FS_BEGIN]
    if brand == "lark":
        responses.append(
            {"error": "authorization_pending", "user_info": {"tenant_brand": "lark"}}
        )
    responses.append(
        {**FS_READY, "user_info": {**FS_READY["user_info"], "tenant_brand": brand}}
    )
    calls = scripted(monkeypatch, responses)
    assert rpc("start", "feishu")["result"]["status"] == "starting"
    ready = wait_for("ready", "feishu")
    assert ready["identity"] == f"{brand}/cli_example123/ou_example123"
    assert ready["url"] == ""
    assert ready["remaining_ms"] <= 60000
    assert FS_BEGIN["device_code"] not in json.dumps(ready)
    assert calls[0][0] == "https://accounts.feishu.cn/oauth/v1/app/registration"
    assert calls[0][1]["form"]["request_user_info"] == "open_id tenant_brand"
    assert calls[-1][0] == (
        "https://accounts.larksuite.com/oauth/v1/app/registration"
        if brand == "lark"
        else calls[0][0]
    )
    assert rpc("apply", "feishu", profile="other").get("error")
    assert "FEISHU_" not in env.read_text()
    assert rpc("apply", "feishu")["result"]["status"] == "saved"
    with setup.messaging.profile_scope("work", allow_current_alias=False):
        channel = load_gateway_config().platforms[Platform.FEISHU]
        settings = FeishuAdapter._load_settings(channel.extra)
        assert channel.enabled
        assert settings.domain_name == brand and settings.connection_mode == "websocket"
        assert settings.app_id == FS_READY["client_id"]
        assert settings.app_secret == FS_READY["client_secret"]
        assert settings.allowed_group_users == {"ou_example123"}
        assert not settings.allow_all_dm and settings.group_policy == "disabled"
    assert FS_READY["client_secret"] not in caplog.text + json.dumps(ready)
    assert "FEISHU_" not in (profiles / ".env").read_text()
    assert rpc("start", "feishu").get("error")


@pytest.mark.parametrize(
    "file,edit",
    [
        (".env", "FEISHU_APP_SECRET=keep"),
        (".env", "FEISHU_GROUP_POLICY=open"),
        (".env", "FEISHU_ALLOWED_USERS=someone"),
        (".env", "GATEWAY_ALLOW_ALL_USERS=true"),
        ("config.yaml", "gateway: {platforms: {feishu: {enabled: false}}}"),
        ("config.yaml", "feishu: {domain: feishu}"),
        ("pairing/feishu-approved.json", '{"someone": {}}'),
    ],
)
def test_feishu_rechecks_before_write(profiles, monkeypatch, file, edit):
    scripted(monkeypatch, [FS_BEGIN, FS_READY])
    rpc("start", "feishu")
    wait_for("ready", "feishu")
    home = profiles / "profiles/work"
    path = home / file
    path.parent.mkdir(exist_ok=True)
    path.write_text(edit)
    assert rpc("apply", "feishu").get("error")
    assert path.read_text() == edit
    assert FS_READY["client_secret"] not in (home / ".env").read_text()
    assert rpc("start", "feishu").get("error")


@pytest.mark.parametrize(
    "bad",
    [
        {
            "verification_uri_complete": "https://open.feishu.cn.evil.invalid/page/launcher?user_code=ABCD-1234"
        },
        {
            "verification_uri_complete": FS_BEGIN["verification_uri_complete"]
            + "&from=hermes"
        },
        {"user_code": "different"},
        {"expire_in": -5},
        {"interval": True},
    ],
)
def test_feishu_bad_page_stops_before_poll(profiles, monkeypatch, bad):
    calls = scripted(monkeypatch, [{**FS_BEGIN, **bad}])
    rpc("start", "feishu")
    wait_for("failed", "feishu")
    assert len(calls) == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"user_info": {"tenant_brand": "feishu"}},
        {"user_info": {"open_id": "ou_otheruser,*"}},
        {"user_info": {"tenant_brand": "invalid"}},
        {"client_secret": "bad\nFEISHU_ALLOW_ALL_USERS=true"},
        {"error": "access_denied"},
    ],
)
def test_feishu_fails_closed_on_ambiguous_authority(profiles, monkeypatch, bad):
    scripted(monkeypatch, [FS_BEGIN, {**FS_READY, **bad}])
    rpc("start", "feishu")
    wait_for("failed", "feishu")
    assert "FEISHU_" not in (profiles / "profiles/work/.env").read_text()


def test_feishu_wait_cancel_conflict_and_rollback(profiles, monkeypatch):
    calls = scripted(monkeypatch, [FS_BEGIN, {"error": "authorization_pending"}])
    rpc("start", "feishu")
    assert wait_for("waiting", "feishu")["url"] == FS_BEGIN["verification_uri_complete"]
    assert rpc("start", "feishu", key="c" * 32).get("error")
    assert rpc("cancel", "feishu")["result"]["status"] == "cancelled"
    assert rpc("apply", "feishu")["result"]["status"] == "expired"
    assert len(calls) <= 2
    scripted(monkeypatch, [FS_BEGIN, FS_READY])
    rpc("start", "feishu")
    wait_for("ready", "feishu")

    def broken(*args, **kwargs):
        raise OSError()

    monkeypatch.setattr(setup.messaging, "_mark_restart_required", broken)
    assert rpc("apply", "feishu").get("error")
    home = profiles / "profiles/work"
    assert (home / ".env").read_text() == "OTHER_KEY=unrelated\n"
    assert (home / "config.yaml").read_text() == "{}\n"


def test_feishu_transport_restricts_form_responses(caplog):
    import asyncio
    import httpx

    async def run():
        replies = iter(
            [
                httpx.Response(400, json={"error": "authorization_pending"}),
                httpx.Response(400, json=FS_READY),
                httpx.Response(307, headers={"Location": "https://other.invalid/"}),
            ]
        )

        def handler(request):
            assert request.method == "POST"
            assert (
                request.headers["content-type"] == "application/x-www-form-urlencoded"
            )
            assert request.content == b"action=poll&device_code=temporary.device.code"
            return next(replies)

        async with httpx.MockTransport(handler) as transport:

            async def poll():
                return await setup._request(
                    transport,
                    "https://example.invalid/",
                    form={"action": "poll", "device_code": FS_BEGIN["device_code"]},
                )

            assert await poll() == {"error": "authorization_pending"}
            with pytest.raises(ValueError):
                await poll()
            with pytest.raises(ValueError):
                await poll()

    asyncio.run(run())
    assert FS_BEGIN["device_code"] not in caplog.text


@pytest.mark.parametrize(
    "platform,identity,key",
    [
        ("dingtalk", "ding123456", "DINGTALK_CLIENT_SECRET"),
        ("wecom", "bot-1234", "WECOM_SECRET"),
        ("qqbot", "123456789/test_owner", "QQ_CLIENT_SECRET"),
    ],
)
@pytest.mark.parametrize("finish", ["apply", "cancel"])
def test_bot_registration_rpc_is_scoped_and_explicit(
    profiles, monkeypatch, platform, identity, key, finish
):
    import asyncio
    import base64
    import os
    import threading

    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    secret = "private-registration-fixture"
    resume = threading.Event()
    bind_keys = []
    home = profiles / "profiles/work"
    env = home / ".env"
    before = {p: p.read_bytes() for p in (env, home / "config.yaml")}

    async def request(client, url, *, body=None, **kwargs):
        if url.endswith("/init"):
            return {"errcode": 0, "nonce": "private-nonce"}
        if url.endswith("/begin"):
            return {
                "errcode": 0,
                "device_code": "private-device-code",
                "verification_uri_complete": (
                    "https://open-dev.dingtalk.com/openapp/registration/openClaw?user_code=TEST-1234"
                ),
                "interval": 2,
            }
        if "/generate?" in url:
            return {
                "data": {
                    "scode": "fixture1234",
                    "auth_url": "https://work.weixin.qq.com/ai/qc/c?s=fixture1234",
                }
            }
        if body and "key" in body:
            bind_keys.append(body["key"])
            return {"retcode": 0, "data": {"task_id": "fixtureqq123"}}
        while not resume.is_set():
            await asyncio.sleep(0.01)
        if platform == "dingtalk":
            return {
                "errcode": 0,
                "status": "SUCCESS",
                "client_id": identity,
                "client_secret": secret,
            }
        if platform == "wecom":
            return {
                "data": {
                    "status": "success",
                    "bot_info": {"botid": identity, "secret": secret},
                }
            }
        nonce = os.urandom(12)
        cipher = AESGCM(base64.b64decode(bind_keys[0])).encrypt(
            nonce, secret.encode(), None
        )
        return {
            "retcode": 0,
            "data": {
                "status": 2,
                "bot_appid": 123456789,
                "user_openid": "test_owner",
                "bot_encrypt_secret": base64.b64encode(nonce + cipher).decode(),
            },
        }

    monkeypatch.setattr(setup, "_request", request)
    assert rpc("start", platform)["result"]["status"] == "starting"
    waiting = wait_for("waiting", platform)
    assert waiting["url"].startswith("https://")
    assert rpc("start", platform, key="e" * 32).get("error")
    assert rpc("apply", platform).get("error")
    resume.set()
    ready = wait_for("ready", platform)
    assert ready["identity"] == identity
    assert not ready.get("url")
    assert rpc("apply", platform, profile="other").get("error")
    assert all(p.read_bytes() == value for p, value in before.items())
    result = rpc(finish, platform)["result"]
    public = json.dumps([waiting, ready, result])
    for private in [secret, "private-nonce", "private-device-code", *bind_keys]:
        assert private not in public
    assert rpc("apply", platform)["result"]["status"] == "expired"
    if finish == "apply":
        assert result["status"] == "saved"
        assert f"{key}={secret}" in env.read_text()
        assert rpc("start", platform).get("error")
    else:
        assert result["status"] == "cancelled"
        assert all(p.read_bytes() == value for p, value in before.items())
    assert secret not in (profiles / ".env").read_text()
    assert secret not in (profiles / "profiles/other/.env").read_text()

"""DingTalk and WeCom bot creation. Only the QR and public bot ID may leave the backend."""

from __future__ import annotations

import asyncio
import re

_DINGTALK = "https://oapi.dingtalk.com/app/registration"
_WECOM = "https://work.weixin.qq.com/ai/qc"
_DINGTALK_QR = re.compile(
    r"https://open-dev\.dingtalk\.com/openapp/registration/openClaw"
    r"\?user_code=([A-Za-z0-9_-]{4,128})(?:&source=(?:openClaw|DING_DWS_CLAW))?"
)
_WECOM_QR = re.compile(
    r"https://work\.weixin\.qq\.com/ai/qc/c\?s=([A-Za-z0-9_-]{4,128})"
    r"(?:&hide_more_btn=(?:true|1))?(?:&for_native=(?:true|1))?"
)
_ID = r"[A-Za-z0-9_-]{4,128}"
_SECRET = r"[A-Za-z0-9._~+/=-]{16,256}"
_TOKEN = r"[A-Za-z0-9._~+/=-]{8,2048}"


def _seconds(value):
    if type(value) is not int or not 0 < value <= 86400:
        raise ValueError("Invalid registration timing")
    return value


def _ok(data, *, require_errcode=False):
    code = data.get("errcode", None if require_errcode else 0)
    if type(code) is not int or code != 0 or data.get("error"):
        # Do not propagate provider messages (including errmsg and fail_reason).
        raise ValueError("Registration denied")
    return data


def _check_public(value, *private):
    if any(token in value for token in private):
        raise ValueError("Invalid registration response")


async def dingtalk(request, publish, limit_expiry, checked):
    # The same ecosystem template as the bundled CLI. The user approves the
    # actual app on DingTalk, which issues its own client ID and secret.
    async def post(action, body):
        data = await request(f"{_DINGTALK}/{action}", body=body)
        return _ok(data, require_errcode=True)

    init = await post("init", {"source": "openClaw"})
    nonce = checked(init.get("nonce"), _TOKEN)
    begin = await post("begin", {"nonce": nonce})
    device = checked(begin.get("device_code"), _TOKEN)
    link = begin.get("verification_uri_complete")
    match = _DINGTALK_QR.fullmatch(link) if isinstance(link, str) else None
    if (
        not match
        or begin.get("user_code", match[1]) != match[1]
        or begin.get("client_secret")
    ):
        raise ValueError("Invalid confirmation page")
    _check_public(link, nonce, device)
    interval = max(2, _seconds(begin.get("interval", 3)))
    limit_expiry(_seconds(begin.get("expires_in", 7200)))
    publish("waiting", url=link)
    while True:
        await asyncio.sleep(interval)
        try:
            result = await post("poll", {"device_code": device})
        except TimeoutError:
            continue
        status = checked(result.get("status"), r"[A-Za-z]{4,16}").upper()
        if status == "WAITING":
            continue
        if status == "EXPIRED":
            publish("expired")
            return
        if status != "SUCCESS":
            raise ValueError("Registration denied")
        app = checked(result.get("client_id"), _ID)
        secret = checked(result.get("client_secret"), _SECRET)
        _check_public(app, nonce, device, secret)
        publish(
            "ready",
            identity=app,
            fields={"client_id": app, "client_secret": secret},
        )
        return


def _wecom_data(response):
    data = _ok(response).get("data")
    if not isinstance(data, dict):
        raise ValueError("Invalid registration response")
    return _ok(data)


async def wecom(request, publish, limit_expiry, checked):
    # The admin console embeds the same short-lived code in the QR and the
    # poll request. Never expose a second page URL or log either request.
    begin = _wecom_data(await request(f"{_WECOM}/generate?source=oria"))
    code = checked(begin.get("scode"), _ID)
    link = begin.get("auth_url")
    match = _WECOM_QR.fullmatch(link) if isinstance(link, str) else None
    if not match or match[1] != code or begin.get("bot_info") or begin.get("secret"):
        raise ValueError("Invalid confirmation page")
    limit_expiry(300)
    publish("waiting", url=link)
    while True:
        try:
            result = _wecom_data(await request(f"{_WECOM}/query_result?scode={code}"))
        except TimeoutError:
            await asyncio.sleep(3)
            continue
        status = checked(result.get("status"), r"[A-Za-z]{4,16}").lower()
        if status in ("init", "pending", "wait", "waiting", "scaned", "scanned"):
            await asyncio.sleep(3)
            continue
        if status in ("expired", "timeout"):
            publish("expired")
            return
        info = result.get("bot_info")
        if status != "success" or not isinstance(info, dict):
            raise ValueError("Registration denied")
        bot = checked(info.get("botid", info.get("bot_id")), _ID)
        if info.get("bot_id", bot) != bot:
            raise ValueError("Ambiguous bot identity")
        secret = checked(info.get("secret"), _SECRET)
        _check_public(bot, code, secret)
        publish("ready", identity=bot, fields={"bot_id": bot, "secret": secret})
        return

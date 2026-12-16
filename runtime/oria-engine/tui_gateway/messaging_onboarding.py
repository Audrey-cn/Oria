"""Ephemeral desktop bot login. No HTTP dashboard state, interactive CLI or raw credentials on IPC."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import datetime
import json
import re
import threading
import time
from urllib.parse import quote

from oria_core_cli import messaging_management as messaging
from oria_core_provider_reference import profile_mutation_fence
from tui_gateway import feishu_onboarding as fs
from tui_gateway import whatsapp_onboarding as wa

_BOT_CHANNELS = frozenset({"dingtalk", "wecom", "qqbot"})
_CREATE_CHANNELS = _BOT_CHANNELS | {"feishu"}
_TTL = 180
_lock = threading.RLock()
_sessions: dict[str, _Login] = {}


@dataclass(repr=False)
class _Login:
    profile: str
    platform: str
    key: str
    home_id: tuple[int, int]
    until: float = field(default_factory=lambda: time.monotonic() + _TTL)
    status: str = "starting"
    url: str = ""
    identity: str = ""
    fields: dict[str, str] = field(default_factory=dict)
    timer: threading.Timer | None = None
    task: asyncio.Task | None = None
    whatsapp: wa.Pairing | None = None


def _checked(value: object, pattern: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(pattern, value, re.ASCII):
        raise ValueError("Invalid pairing response")
    return value


def _forget(login: _Login) -> None:
    with _lock:
        if _sessions.get(login.key) is not login:
            return
        del _sessions[login.key]
        login.fields.clear()
        login.url = ""
        if login.timer:
            login.timer.cancel()
        if login.whatsapp:
            login.whatsapp.close()
        if login.task is not None and not login.task.done():
            login.task.get_loop().call_soon_threadsafe(login.task.cancel)


def _schedule_expiry(login: _Login) -> None:
    if login.timer:
        login.timer.cancel()
    login.timer = threading.Timer(
        max(0, login.until - time.monotonic()), _forget, args=(login,)
    )
    login.timer.daemon = True
    login.timer.start()


def _publish(login: _Login, status: str, *, url="", identity="", fields=None) -> None:
    with _lock:
        if _sessions.get(login.key) is not login or login.until <= time.monotonic():
            raise asyncio.CancelledError
        login.status = status
        login.url = url
        login.identity = identity
        login.fields = fields or {}


async def _request(client, url, *, headers=None, body=None, form=None):
    # Use the transport directly. HTTP clients can log the complete URL (including
    # an iLink poll code) and follow redirects or accept ambient cookies.
    import httpx

    request = httpx.Request(
        "POST" if body is not None or form is not None else "GET",
        url,
        json=body,
        data=form,
        headers=headers,
        extensions={"timeout": httpx.Timeout(35, connect=10).as_dict()},
    )
    try:
        async with asyncio.timeout(36):
            response = await client.handle_async_request(request)
            try:
                pending = (
                    form
                    and form.get("action") == "poll"
                    and response.status_code == 400
                )
                if response.status_code not in (200, 201) and not pending:
                    raise ValueError("Unavailable")
                data = bytearray()
                async for chunk in response.aiter_bytes(chunk_size=4096):
                    data.extend(chunk)
                    if len(data) > 32768:
                        raise ValueError("Invalid response")
            finally:
                await response.aclose()
    except httpx.ReadTimeout:
        raise TimeoutError from None
    result = json.loads(data)
    if not isinstance(result, dict) or (pending and not result.get("error")):
        raise ValueError("Invalid response")
    return result


def _limit_expiry(login, seconds):
    with _lock:
        if _sessions.get(login.key) is not login:
            raise asyncio.CancelledError
        if seconds < login.until - time.monotonic():
            login.until = time.monotonic() + seconds
            _schedule_expiry(login)


async def _telegram(login: _Login, client) -> None:
    from oria_core_cli.telegram_managed_bot import DEFAULT_API_URL

    endpoint = DEFAULT_API_URL + "/v1/telegram/pairings"
    data = await _request(client, endpoint, body={"bot_name": "Oria"})
    pairing = _checked(data.get("pairing_id"), r"[a-zA-Z0-9_-]{1,128}")
    bearer = _checked(data.get("poll_token"), r"[a-zA-Z0-9._~+/=-]{1,2048}")
    link = _checked(
        data.get("deep_link"),
        (
            r"https://t\.me/newbot/[A-Za-z0-9_]{2,29}[Bb][Oo][Tt]/"
            r"[A-Za-z0-9_]{2,29}[Bb][Oo][Tt](?:\?name=[A-Za-z0-9%+_.-]{1,180})?"
        ),
    )
    if data.get("qr_payload") and data["qr_payload"] != link:
        raise ValueError("Unexpected QR payload")
    if data.get("expires_at"):
        expires = datetime.fromisoformat(data["expires_at"])
        if expires.tzinfo is None:
            raise ValueError("Invalid expiration")
        _limit_expiry(login, expires.timestamp() - time.time())
    _publish(login, "waiting", url=link)
    while True:
        await asyncio.sleep(2)
        result = await _request(
            client,
            endpoint + "/" + pairing,
            headers={"Authorization": "Bearer " + bearer},
        )
        if result.get("status") == "waiting":
            continue
        if result.get("status") in ("expired", "claimed"):
            _publish(login, "expired")
            return
        if result.get("status") != "ready":
            raise ValueError("Invalid status")
        owner = _checked(str(result.get("owner_user_id")), r"[1-9][0-9]{0,19}")
        token = _checked(result.get("token"), r"[0-9]{1,20}:[a-zA-Z0-9_-]{30,128}")
        _publish(login, "ready", identity=owner, fields={"bot_token": token})
        return


async def _weixin(login: _Login, client) -> None:
    from plugins.platforms.weixin import adapter as wx

    headers = {
        "iLink-App-Id": wx.ILINK_APP_ID,
        "iLink-App-ClientVersion": str(wx.ILINK_APP_CLIENT_VERSION),
    }
    host = wx.ILINK_BASE_URL
    allowed = r"https://[a-zA-Z0-9-]+\.weixin\.qq\.com"
    data = await _request(
        client, f"{host}/{wx.EP_GET_BOT_QR}?bot_type=3", headers=headers
    )
    code = _checked(data.get("qrcode"), r"[A-Za-z0-9._+=/-]{1,512}")
    link = _checked(
        data.get("qrcode_img_content"),
        r"https://liteapp\.weixin\.qq\.com/[a-zA-Z0-9_/?&=+%.-]{1,768}",
    )
    _publish(login, "waiting", url=link)
    while True:
        await asyncio.sleep(1)
        try:
            result = await _request(
                client,
                f"{host}/{wx.EP_GET_QR_STATUS}?qrcode={quote(code, safe='')}",
                headers=headers,
            )
        except TimeoutError:
            continue  # Long polls can time out before the user scans.
        status = result.get("status")
        if status == "wait":
            continue
        if status in ("scaned", "scaned_but_redirect"):
            if status == "scaned_but_redirect":
                host = _checked("https://" + str(result.get("redirect_host")), allowed)
            _publish(login, "scanned")
            continue
        if status == "expired":
            _publish(login, "expired")
            return
        if status != "confirmed":
            raise ValueError("Invalid status")
        account = _checked(
            result.get("ilink_bot_id"),
            r"[A-Za-z0-9_-]{1,100}(?:@[A-Za-z0-9_.-]{1,40})?",
        )
        base = _checked((result.get("baseurl") or host).rstrip("/"), allowed)
        token = _checked(result.get("bot_token"), r"[A-Za-z0-9._+:/=-]{1,4096}")
        _publish(
            login,
            "ready",
            identity=account,
            fields={
                "account_id": account,
                "base_url": base,
                "token": token,
            },
        )
        return


def _registration(platform: str):
    # Keep optional vendor dependencies out of gateway startup.
    if platform == "feishu":
        return fs.register
    if platform == "qqbot":
        from tui_gateway.qqbot_onboarding import register
        return register
    from tui_gateway import enterprise_onboarding
    return {"dingtalk": enterprise_onboarding.dingtalk, "wecom": enterprise_onboarding.wecom}[platform]


def _check_registration(home, profile, platform):
    if platform == "feishu":
        fs.check_target(home, profile)
        fs.check_fields(messaging._catalog_lookup(platform)["env_vars"])
    else:
        from tui_gateway import bot_onboarding
        bot_onboarding.check_target(home, profile, platform)
    if messaging._multiplex_update_conflict(profile, platform, True):
        raise ValueError("Channel is managed by Default")


async def _connect(login: _Login) -> None:
    with _lock:
        if _sessions.get(login.key) is not login:
            return
        login.task = asyncio.current_task()
    try:
        import httpx

        async with httpx.AsyncHTTPTransport(
            retries=1, trust_env=login.platform not in _CREATE_CHANNELS
        ) as client:
            if login.platform in _CREATE_CHANNELS:
                from functools import partial

                await _registration(login.platform)(
                    partial(_request, client),
                    partial(_publish, login),
                    partial(_limit_expiry, login),
                    _checked,
                )
            elif login.platform == "telegram":
                await _telegram(login, client)
            else:
                await _weixin(login, client)
    except Exception:
        # Provider errors can echo poll tokens, raw credentials, or QR URLs.
        _publish(login, "failed")
    finally:
        with _lock:
            login.task = None


def _worker(login: _Login) -> None:
    try:
        if login.whatsapp:
            try:
                login.whatsapp.pair(lambda status, **kw: _publish(login, status, **kw))
            except Exception:
                _publish(login, "failed")
        else:
            asyncio.run(_connect(login))
    except asyncio.CancelledError:
        pass


def _check_target(home, platform: str) -> bool:
    """Return whether to seed the Telegram allowlist. Never replace an existing identity."""
    from oria_core_cli.config import require_env_writable

    env = messaging.load_env()
    sources = messaging.get_secret_source_values(home)
    config = (messaging.load_config().get("platforms") or {}).get(platform) or {}
    extra = config.get("extra") or {}
    keys = (
        ("bot_token", "token")
        if platform == "telegram"
        else ("account_id", "token", "base_url")
    )

    def configured(key):
        name = platform.upper() + "_" + key.upper()
        return env.get(name) or sources.get(name) or config.get(key) or extra.get(key)

    runtime = messaging.read_profile_runtime_status(home) or {}
    state = (runtime.get("platforms") or {}).get(platform) or {}
    if (
        any(configured(key) for key in keys)
        or state.get("state") == "connected"
        or platform == "weixin"
        and any((home / "weixin" / "accounts").glob("*.json"))
    ):
        raise ValueError("Already configured")
    seed_owner = platform == "telegram" and not configured("allowed_users")
    writes = ["bot_token"] if platform == "telegram" else list(keys)
    if seed_owner:
        writes.append("allowed_users")
    for key in writes:
        require_env_writable(f"{platform}_{key}".upper(), "set")
    return seed_owner


def _home_id(home):
    info = home.stat()
    return info.st_dev, info.st_ino


def onboarding(profile: str, platform: str, key: str, action: str) -> dict:
    _checked(platform, "telegram|weixin|whatsapp|feishu|dingtalk|wecom|qqbot")
    _checked(key, "[a-f0-9]{32}")
    _checked(action, "start|status|apply|cancel")
    reply = {"profile": profile, "platform": platform, "key": key}
    with _lock:
        login = _sessions.get(key)
        if login and (login.platform != platform or login.profile != profile):
            raise ValueError("Mismatched scope")
        if action == "start":
            if login or len(_sessions) >= 16:
                raise ValueError("Busy")
            if platform in _CREATE_CHANNELS:
                messaging.check_onboarding_paths(profile)
                if any(
                    x.profile == profile and x.platform == platform
                    for x in _sessions.values()
                ):
                    raise ValueError("Busy")
            if platform == "whatsapp":
                wa.check_paths(profile)
                if any(x.profile == profile and x.whatsapp for x in _sessions.values()):
                    raise ValueError("Busy")
            with messaging.profile_scope(profile, allow_current_alias=False) as home:
                with profile_mutation_fence(home):
                    login = _Login(profile, platform, key, _home_id(home))
                    if platform in _CREATE_CHANNELS:
                        _check_registration(home, profile, platform)
                    elif platform == "whatsapp":
                        try:
                            login.whatsapp = wa.Pairing(wa.check_target(home, profile))
                        except wa.MissingBridge:
                            return {**reply, "status": "bridge_missing"}
                    else:
                        _check_target(home, platform)
            _sessions[key] = login
            try:
                _schedule_expiry(login)
                threading.Thread(target=_worker, args=(login,), daemon=True).start()
            except Exception:
                _forget(login)
                raise
        elif action == "cancel":
            if login:
                _forget(login)
            return {**reply, "status": "cancelled"}
        if not login or login.until <= time.monotonic():
            if login:
                _forget(login)
            return {**reply, "status": "expired"}
        if action == "apply":
            if login.status != "ready" or not login.fields:
                raise ValueError("Pending")
            try:
                if platform in _CREATE_CHANNELS:
                    messaging.check_onboarding_paths(profile)
                if login.whatsapp:
                    wa.check_paths(profile)
                with messaging.profile_scope(
                    profile, allow_current_alias=False
                ) as home:
                    with profile_mutation_fence(home):
                        if _home_id(home) != login.home_id:
                            raise ValueError("Profile replaced")
                        if platform in _CREATE_CHANNELS:
                            _check_registration(home, profile, platform)
                            if login.until <= time.monotonic():
                                return {**reply, "status": "expired"}
                            if platform == "feishu":
                                generation = fs.save(home, profile, login.fields)
                            else:
                                from tui_gateway import bot_onboarding
                                generation = bot_onboarding.save(home, profile, platform, login.fields)
                            return {
                                **reply,
                                "status": "saved",
                                "generation": generation,
                            }
                        if login.whatsapp:
                            if login.until <= time.monotonic():
                                return {**reply, "status": "expired"}
                            generation = login.whatsapp.save(
                                profile, home, login.fields
                            )
                            return {
                                **reply,
                                "status": "saved",
                                "generation": generation,
                            }
                        fields = {}
                        if _check_target(home, platform):
                            fields["allowed_users"] = login.identity
                        if login.until <= time.monotonic():
                            return {**reply, "status": "expired"}
                        fields.update(login.fields)
                        receipt = messaging.update_messaging_platform(
                            profile=profile,
                            platform_id=platform,
                            enabled=True,
                            fields=fields,
                            clear_fields=[],
                        )
                        env = messaging.load_env()
                        if not receipt["ok"] or any(
                            env.get(f"{platform}_{key}".upper()) != value
                            for key, value in fields.items()
                        ):
                            raise ValueError("Could not verify saved settings")
                        return {
                            **reply,
                            "status": "saved",
                            "generation": receipt["generation"],
                        }
            finally:
                _forget(login)
        if login.status in ("expired", "failed"):
            _forget(login)
            return {**reply, "status": login.status}
        return {
            **reply,
            "status": login.status,
            "url": login.url,
            "identity": login.identity,
            "remaining_ms": max(0, int((login.until - time.monotonic()) * 1000)),
        }

"""Ephemeral desktop registration through the QQ Bot bind-task protocol."""

from __future__ import annotations

import asyncio

# The CLI permits a portal override and attributes its QR to the CLI project.
# Desktop binds only at QQ's portal and identifies itself as Oria.
_PORTAL = "https://q.qq.com"
_HEADERS = {
    "Accept": "application/json",
    "Content-Type": "application/json",
    "User-Agent": "Oria",
}


def available() -> bool:
    """Do not offer a binding the local runtime cannot decrypt or use."""
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        from plugins.platforms.qqbot.adapter import check_qq_requirements
    except (ImportError, OSError):
        return False
    return callable(AESGCM) and check_qq_requirements()


async def _post(request, path, body):
    try:
        result = await request(_PORTAL + path, headers=_HEADERS, body=body)
    except TimeoutError:
        if "task_id" in body:
            raise
        raise ValueError("QQ registration timed out") from None
    except Exception:
        # A transport error may contain an echoed bind key or raw response.
        raise ValueError("QQ portal unavailable") from None
    code, data = result.get("retcode"), result.get("data")
    if type(code) is not int or code != 0 or not isinstance(data, dict):
        raise ValueError("Invalid QQ portal response")
    return data


def _echoes_key(value, key):
    # Account for unpadded URL-safe base64 in public identifiers.
    return key.rstrip("=") in value.replace("-", "+").replace("_", "/")


def _credentials(data, key, task, checked):
    from cryptography.exceptions import InvalidTag
    from plugins.platforms.qqbot.crypto import decrypt_secret

    app = data.get("bot_appid")
    app = checked(str(app) if type(app) is int else app, r"[1-9][0-9]{0,19}")
    encrypted = checked(data.get("bot_encrypt_secret"), r"[A-Za-z0-9+/]{1,512}={0,2}")
    if len(encrypted) % 4:
        raise ValueError("Invalid QQ ciphertext")
    try:
        secret = decrypt_secret(encrypted, key)
    except (InvalidTag, ValueError):
        raise ValueError("Invalid QQ credentials") from None
    secret = checked(secret, r"[A-Za-z0-9._~+/=-]{16,256}")
    fields = {"app_id": app, "client_secret": secret}
    identity = app
    owner = data.get("user_openid")
    if owner not in (None, ""):
        owner = checked(owner, r"[A-Za-z0-9_-]{1,128}")
        identity += "/" + owner
        fields["allowed_users"] = owner
    if secret in identity or secret in task or _echoes_key(identity, key):
        raise ValueError("Invalid QQ public identity")
    return identity, fields


async def register(request, publish, limit_expiry, checked):
    if not available():
        raise ValueError("QQ registration unavailable")
    from plugins.platforms.qqbot import constants
    from plugins.platforms.qqbot.crypto import generate_bind_key

    key = generate_bind_key()
    result = await _post(request, constants.ONBOARD_CREATE_PATH, {"key": key})
    task = checked(result.get("task_id"), r"[A-Za-z0-9_-]{1,256}")
    if _echoes_key(task, key):
        raise ValueError("Invalid QQ task")
    limit_expiry(600)
    publish(
        "waiting",
        url=f"{_PORTAL}/qqbot/openclaw/connect.html?task_id={task}&_wv=2&source=oria",
    )
    while True:
        try:
            data = await _post(request, constants.ONBOARD_POLL_PATH, {"task_id": task})
        except TimeoutError:
            await asyncio.sleep(constants.ONBOARD_POLL_INTERVAL)
            continue
        status = data.get("status")
        if type(status) is not int or data.get("task_id", task) != task:
            raise ValueError("Invalid QQ binding")
        if status == 3:
            publish("expired")
            return
        if status == 2:
            identity, fields = _credentials(data, key, task, checked)
            publish("ready", identity=identity, fields=fields)
            return
        if status not in (0, 1):
            raise ValueError("Unknown QQ status")
        await asyncio.sleep(constants.ONBOARD_POLL_INTERVAL)

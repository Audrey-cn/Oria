"""Feishu/Lark application registration for a previously empty desktop channel."""

from __future__ import annotations

import asyncio
import os
import re

from agent.secret_scope import current_secret_scope
from oria_core_cli import config, messaging_management as messaging
from oria_core_cli.config_backend import ConfigBackendUnavailable
from oria_core_constants import get_process_oria_core_home
from utils import atomic_write_bytes

_ENDPOINTS = {
    "feishu": "https://accounts.feishu.cn/oauth/v1/app/registration",
    "lark": "https://accounts.larksuite.com/oauth/v1/app/registration",
}
_LINK = re.compile(
    r"https://open\.(?:feishu\.cn|larksuite\.com)/page/(?:openclaw|launcher)\?user_code=([A-Za-z0-9_-]{4,64})"
)
_DEFAULTS = {
    "FEISHU_GROUP_POLICY": "disabled",
    "FEISHU_ALLOW_ALL_USERS": "false",
    "FEISHU_CONNECTION_MODE": "websocket",
}
_FIELDS = ("allowed_users", "domain", "app_id", "app_secret")


def _seconds(value):
    if type(value) is not int or value <= 0:
        raise ValueError("Invalid timing")
    return value


async def register(request, publish, limit_expiry, checked):
    # Feishu's PersonalAgent protocol bootstraps on accounts.feishu.cn.
    # Desktop adds the Oria create-only request to the validated registration URL.
    domain = "feishu"
    result = await request(
        _ENDPOINTS[domain],
        form={
            "action": "begin",
            "archetype": "PersonalAgent",
            "auth_method": "client_secret",
            "request_user_info": "open_id tenant_brand",
        },
    )
    device = checked(result.get("device_code"), r"[a-zA-Z0-9._~+/=-]{8,2048}")
    link = result.get("verification_uri_complete")
    match = _LINK.fullmatch(link) if isinstance(link, str) else None
    if (
        result.get("error")
        or not match
        or match[1] != result.get("user_code")
        or device in link
    ):
        raise ValueError("Invalid confirmation page")
    interval = _seconds(result.get("interval", 5))
    limit_expiry(_seconds(result.get("expire_in", result.get("expires_in", 600))))
    publish("waiting", url=link)
    while True:
        try:
            data = await request(
                _ENDPOINTS[domain], form={"action": "poll", "device_code": device}
            )
        except TimeoutError:
            await asyncio.sleep(interval)
            continue
        info = data.get("user_info") or {}
        brand = info.get("tenant_brand", domain)
        error = data.get("error")
        if error in ("expired_token", "invalid_grant"):
            publish("expired")
            return
        if error and error not in ("authorization_pending", "slow_down"):
            raise ValueError("Registration denied")
        if brand != domain:
            if domain != "feishu" or brand != "lark":
                raise ValueError("Unexpected tenant")
            # Only accept credentials issued by the final accounts host.
            domain = "lark"
            continue
        if not error and (data.get("client_id") or data.get("client_secret")):
            owner = checked(info.get("open_id"), r"ou_[A-Za-z0-9_-]{8,96}")
            app = checked(data.get("client_id"), r"cli_[A-Za-z0-9_-]{8,64}")
            secret = checked(data.get("client_secret"), r"[a-zA-Z0-9._~+/=-]{16,256}")
            publish(
                "ready",
                identity=f"{domain}/{app}/{owner}",
                fields={
                    "allowed_users": owner,
                    "domain": domain,
                    "app_id": app,
                    "app_secret": secret,
                },
            )
            return
        if error == "slow_down":
            interval = min(interval + 5, 60)
        await asyncio.sleep(interval)


def check_fields(env_keys):
    if not {"FEISHU_" + key.upper() for key in _FIELDS}.issubset(env_keys):
        raise ValueError("Incomplete channel plugin")


def check_target(home, profile):
    """Run within the exact profile scope before starting and again under the write fence."""
    if (
        messaging.check_onboarding_paths(profile) != home
        or not config.supports_file_tooling()
    ):
        raise ValueError("Cannot update Profile")
    key = "platforms.feishu.enabled"
    if config.managed_scope.is_key_managed(key) or config.get_config_backend().locked(
        home, key
    ):
        raise ValueError("Managed channel")
    for name in (*_DEFAULTS, *("FEISHU_" + k.upper() for k in _FIELDS)):
        config.require_env_writable(name, "set")
    sources = [
        messaging.load_env(),
        messaging.get_secret_source_values(home),
        current_secret_scope() or {},
    ]
    if get_process_oria_core_home() == home:
        sources.append(os.environ)
    for source in sources:
        if (
            any(k.upper().startswith("FEISHU_") for k in source)
            or source.get("GATEWAY_ALLOWED_USERS")
            or (source.get("GATEWAY_ALLOW_ALL_USERS") or "").strip().lower()
            not in ("", "false", "0", "no")
        ):
            raise ValueError("Existing settings")
    doc = messaging.load_config()
    gateway = doc.get("gateway") or {}
    runtime = messaging.read_profile_runtime_status(home) or {}
    if (
        isinstance(doc, config.FailedConfigRead)
        or "feishu" in doc
        or "feishu" in (doc.get("platforms") or {})
        or "feishu" in (gateway.get("platforms") or {})
        or doc.get("allow_all_users")
        or gateway.get("allow_all_users")
        or (runtime.get("platforms") or {}).get("feishu", {}).get("state")
        == "connected"
        or any(
            os.path.lexists(folder / f"feishu-{kind}.json")
            for folder in (home / "pairing", home / "platforms/pairing")
            for kind in ("approved", "pending")
        )
    ):
        raise ValueError("Existing channel")


def save(home, profile, fields):
    """The caller holds profile_mutation_fence. Persist restrictions before credentials."""
    paths = (home / ".env", home / "config.yaml", messaging._restart_marker_path(home))
    previous = {path: path.read_bytes() if path.exists() else None for path in paths}
    expected = {**_DEFAULTS, **{"FEISHU_" + k.upper(): fields[k] for k in _FIELDS}}
    env = (
        {name: os.environ.get(name) for name in expected}
        if profile == "default"
        else {}
    )
    try:
        # Internal policy knobs are deliberately absent from the public form.
        for name, value in _DEFAULTS.items():
            config.save_env_value(name, value, update_process_env=profile == "default")
        saved = messaging.load_env()
        if any(saved.get(name) != value for name, value in _DEFAULTS.items()):
            raise ValueError("Could not save access policy")
        receipt = messaging.update_messaging_platform(
            profile=profile,
            platform_id="feishu",
            enabled=True,
            fields=fields,
            clear_fields=[],
        )
        saved = messaging.load_env()
        if (
            not receipt["ok"]
            or any(saved.get(name) != value for name, value in expected.items())
            or messaging.load_config()["platforms"]["feishu"]["enabled"] is not True
        ):
            raise ValueError("Could not verify settings")
        return receipt["generation"]
    except (Exception, ConfigBackendUnavailable):
        for name, value in env.items():
            config._publish_env_value(name, value)
        for path, data in previous.items():
            if data is None:
                path.unlink(missing_ok=True)
            elif not path.exists() or path.read_bytes() != data:
                atomic_write_bytes(path, data)
        config.invalidate_env_cache()
        raise

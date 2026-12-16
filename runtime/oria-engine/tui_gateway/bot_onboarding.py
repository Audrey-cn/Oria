"""Create-only desktop bot settings. The caller holds the exact Profile's mutation fence."""

from __future__ import annotations

import inspect
import json
import os
from pathlib import Path
import re

from agent.secret_scope import current_secret_scope
from gateway.platform_registry import platform_registry
from oria_core_cli import config, messaging_management as messaging
from oria_core_cli.config_backend import ConfigBackendUnavailable, write_config_key
from oria_core_cli.env_loader import resolve_home_dotenv
from oria_core_constants import get_oria_core_home, get_routing_process_oria_core_home
from utils import atomic_write_bytes

_CREDENTIALS = {
    "dingtalk": {
        "client_id": "DINGTALK_CLIENT_ID",
        "client_secret": "DINGTALK_CLIENT_SECRET",
    },
    "wecom": {"bot_id": "WECOM_BOT_ID", "secret": "WECOM_SECRET"},
    "qqbot": {"app_id": "QQ_APP_ID", "client_secret": "QQ_CLIENT_SECRET"},
}
_POLICY = {
    "dingtalk": {
        "DINGTALK_ALLOW_ALL_USERS": "false",
        "DINGTALK_REQUIRE_MENTION": "true",
    },
    "wecom": {
        "WECOM_ALLOW_ALL_USERS": "false",
        "WECOM_DM_POLICY": "pairing",
        "WECOM_GROUP_POLICY": "disabled",
    },
    "qqbot": {"QQ_ALLOW_ALL_USERS": "false"},
}


def _channel_settings(platform: str, *, owner: bool) -> dict:
    # QQ consumes policies only from YAML. Without a verified sender ID, let
    # DMs reach the gateway's pairing gate. Never turn a bot ID into a sender.
    settings = {"enabled": True}
    if platform != "wecom":
        extra = {"group_policy": "disabled"}
        if platform == "qqbot":
            extra["dm_policy"] = "allowlist" if owner else "pairing"
        settings["extra"] = extra
    return settings


def _check_plugin(platform: str) -> None:
    entry = messaging._catalog_lookup(platform)
    plugin = platform_registry.get(platform)
    expected = (
        Path(__file__).resolve().parents[1]
        / "plugins/platforms"
        / platform
        / "adapter.py"
    )
    if (
        not entry
        or not plugin
        or plugin.trusted_inbound
        or Path(inspect.getfile(plugin.adapter_factory)).resolve() != expected
        or set(entry["required_env"]) != set(_CREDENTIALS[platform].values())
        or set(plugin.required_env) != set(entry["required_env"])
    ):
        raise ValueError("Unavailable bot adapter")
    fields = messaging._public_platform_field_map(entry)
    required = dict(_CREDENTIALS[platform])
    if platform == "qqbot":
        from tui_gateway.qqbot_onboarding import available

        if not available():
            raise ValueError("QQ registration unavailable")
        required["allowed_users"] = "QQ_ALLOWED_USERS"
    else:
        from tui_gateway import enterprise_onboarding

        if not callable(getattr(enterprise_onboarding, platform, None)):
            raise ValueError("Bot registration unavailable")
    if not required.items() <= fields.items():
        raise ValueError("Incomplete channel plugin")
    for name in (*required.values(), *_POLICY[platform]):
        config.validate_env_var_name_for_write(name)
        config.require_env_writable(name, "set")


def _check_config(doc: dict, names: tuple[str, ...]) -> None:
    # The gateway merges all four shapes, including gateway.<platform>
    # shorthand, manifest aliases, and the legacy gateway.json base layer.
    if not isinstance(doc, dict) or isinstance(doc, config.FailedConfigRead):
        raise ValueError("Invalid channel settings")
    for section in (doc, doc.get("gateway", {})):
        if (
            not isinstance(section, dict)
            or not isinstance(section.get("platforms", {}), dict)
            or section.get("allow_all_users")
            or section.get("allowed_users")
            or section.get("unauthorized_dm_behavior", "pair") != "pair"
        ):
            raise ValueError("Incompatible access policy")
        for key in (*section, *section.get("platforms", {})):
            name = str(key).strip().lower()
            if name in names or name.removeprefix("platforms.") in names:
                raise ValueError("Existing channel")


def _check_sources(home: Path, platform: str) -> None:
    env = home / ".env"
    if env.exists() and b"\0" in env.read_bytes():
        raise ValueError("Unsupported settings encoding")
    sources = [
        messaging.load_env(),
        resolve_home_dotenv(home),  # launch parser also accepts quoted names
        messaging.get_secret_source_values(home),
        current_secret_scope(),
    ]
    if get_routing_process_oria_core_home() == home:
        sources.append(os.environ)
    prefixes = ("QQ_", "QQBOT_") if platform == "qqbot" else (platform.upper() + "_",)
    for source in sources:
        if source is None:
            raise ValueError("Missing Profile scope")
        for key, value in source.items():
            key = key.upper()
            if (
                (key.startswith(prefixes) and not key.startswith("WECOM_CALLBACK_"))
                or (key == "GATEWAY_ALLOWED_USERS" and value)
                or (
                    key == "GATEWAY_ALLOW_ALL_USERS"
                    and value.strip().lower() not in ("", "false", "0", "no")
                )
            ):
                raise ValueError("Existing channel or access policy")


def check_target(home: Path, profile: str, platform: str) -> None:
    """Check eligibility for inventory, registration and again before apply."""
    if (
        platform not in _CREDENTIALS
        or messaging.check_onboarding_paths(profile) != home
        or get_oria_core_home() != home
        or not config.supports_file_tooling()
    ):
        raise ValueError("Cannot update Profile")
    _check_sources(home, platform)
    path = f"platforms.{platform}"
    extra = _channel_settings(platform, owner=False).get("extra", {})
    for key in (
        "platforms",
        path,
        f"{path}.enabled",
        f"{path}.extra",
        *(f"{path}.extra.{k}" for k in extra),
    ):
        if config.managed_scope.is_key_managed(
            key
        ) or config.get_config_backend().locked(home, key):
            raise ValueError("Managed channel")

    names = (platform, platform + "-platform")
    if platform == "qqbot":
        names += ("qq",)
    _check_config(config.require_readable_config_before_write(), names)
    _check_config(messaging.load_config(), names)
    legacy = home / "gateway.json"
    if legacy.exists():
        _check_config(json.loads(legacy.read_text(encoding="utf-8-sig")), names)
    marker = messaging._restart_marker_path(home)
    if marker.exists():
        markers = json.loads(marker.read_text(encoding="utf-8"))["platforms"]
        if markers != messaging._read_restart_markers(home) or any(
            name in markers for name in names
        ):
            raise ValueError("Pending or unreadable channel updates")

    runtime = messaging.read_profile_runtime_status(home) or {}
    if any(
        str(key).strip().lower() in names
        and state.get("state") in ("connected", "connecting", "reconnecting")
        for key, state in (runtime.get("platforms") or {}).items()
    ):
        raise ValueError("Active channel")
    if any(
        os.path.lexists(folder / f"{name}-{kind}.json")
        for folder in (home / "platforms/pairing", home / "pairing")
        for name in names
        for kind in ("approved", "pending")
    ):
        raise ValueError("Existing pairing")
    _check_plugin(platform)


def _env_updates(platform: str, fields: dict[str, str]) -> dict[str, str]:
    keys = dict(_CREDENTIALS[platform])
    if platform == "qqbot" and "allowed_users" in fields:
        keys["allowed_users"] = "QQ_ALLOWED_USERS"
    if fields.keys() != keys.keys():
        raise ValueError("Unexpected channel fields")
    updates = dict(_POLICY[platform])
    for key, env in keys.items():
        value = fields[key]
        if key.endswith("secret"):
            pattern = r"[A-Za-z0-9._~+/=-]{16,256}"
        elif key == "app_id":
            pattern = r"[1-9][0-9]{0,19}"
        else:
            pattern = (
                r"[A-Za-z0-9_-]{1,128}"
                if key == "allowed_users"
                else r"[A-Za-z0-9_-]{4,128}"
            )
        if not isinstance(value, str) or not re.fullmatch(pattern, value):
            raise ValueError("Invalid channel fields")
        updates[env] = value
    return updates


def save(home: Path, profile: str, platform: str, fields: dict[str, str]) -> str:
    """Commit policy before credentials. No credentials enter the shared process environment."""
    if (
        messaging.check_onboarding_paths(profile) != home
        or get_oria_core_home() != home
    ):
        raise ValueError("Cannot update Profile")
    updates = _env_updates(platform, fields)
    settings = _channel_settings(platform, owner="allowed_users" in fields)
    marker = messaging._restart_marker_path(home)
    env, yaml = home / ".env", home / "config.yaml"
    previous = {p: p.read_bytes() if p.exists() else None for p in (env, yaml, marker)}
    env_mode = env.stat().st_mode & 0o777 if previous[env] is not None else None
    runtime = messaging.read_profile_runtime_status(home)
    before = config.require_readable_config_before_write()
    try:
        write_config_key(yaml, f"platforms.{platform}", settings)
        expected = {
            **before,
            "platforms": {**before.get("platforms", {}), platform: settings},
        }
        if (
            config.require_readable_config_before_write() != expected
            or messaging.load_config()["platforms"][platform] != settings
        ):
            raise ValueError("Could not verify access policy")
        generation = messaging._mark_restart_required(home, platform, runtime)
        if messaging._read_restart_markers(home)[platform]["generation"] != generation:
            raise ValueError("Could not verify restart marker")

        # All keys are newly created. Append as a single atomic replacement,
        # preserving existing bytes and keeping related credentials together.
        with config._env_write_lock(env):
            original = previous[env] or b""
            separator = b"\n" if original and not original.endswith(b"\n") else b""
            additions = "".join(
                f"{k}={config._quote_env_value(v)}\n" for k, v in updates.items()
            )
            atomic_write_bytes(
                env, original + separator + additions.encode("ascii"), mode=0o600
            )
            config.invalidate_env_cache()
            if not all(
                updates.items() <= saved.items()
                for saved in (messaging.load_env(), resolve_home_dotenv(home))
            ):
                raise ValueError("Could not verify channel settings")
        return generation
    except (Exception, ConfigBackendUnavailable):
        for path, data in previous.items():
            if data is None:
                path.unlink(missing_ok=True)
            elif not path.exists() or path.read_bytes() != data:
                atomic_write_bytes(path, data, mode=env_mode if path == env else None)
        config.invalidate_env_cache()
        raise

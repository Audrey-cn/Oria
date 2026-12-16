"""Shared Profile-scoped messaging catalog and pairing business logic.

The dashboard HTTP routes and the TUI Gateway both delegate here so channel
state is resolved once, against the exact Hermes Profile.  Public inventory
projection deliberately omits credential values, redacted values, raw env
names, filesystem paths, and authentication material.
"""

from __future__ import annotations

from contextlib import contextmanager
import json
import logging
import os
import re
import secrets
import urllib.request
from pathlib import Path
from collections.abc import Collection
from gateway.config_env import builtin_platform_status
from oria_core_cli.env_loader import get_secret_source_values
from typing import Any, Callable, Iterable, Optional

from gateway.status import (
    GatewayLiveness,
    get_running_pid_cached,
    get_runtime_status_running_pid,
    read_runtime_status,
    resolve_gateway_liveness,
)
from oria_core_cli.config import (
    OPTIONAL_ENV_VARS,
    get_env_path,
    load_config,
    load_env,
    remove_env_value,
    redact_key,
    save_env_value,
    write_platform_config_field,
)
from oria_core_provider_reference import profile_mutation_fence

_log = logging.getLogger(__name__)

_ALLOWLIST_KEY_RE = re.compile(r"_ALLOWED(?:_[A-Z]+)?$")

_GATEWAY_HEALTH_URL = os.getenv("GATEWAY_HEALTH_URL")
try:
    _GATEWAY_HEALTH_TIMEOUT = float(os.getenv("GATEWAY_HEALTH_TIMEOUT", "1"))
except (TypeError, ValueError):
    _GATEWAY_HEALTH_TIMEOUT = 1.0
_GATEWAY_HEALTH_TIMEOUT = min(1.0, max(0.001, _GATEWAY_HEALTH_TIMEOUT))


class MessagingValidationError(ValueError):
    """A channel field failed business validation."""


class PairingRequestError(RuntimeError):
    """A pairing request failed with an HTTP-compatible status and detail."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _probe_gateway_health() -> tuple[bool, dict | None]:
    if not _GATEWAY_HEALTH_URL:
        return False, None
    base = _GATEWAY_HEALTH_URL.rstrip("/")
    if base.endswith("/health/detailed"):
        base = base[: -len("/health/detailed")]
    elif base.endswith("/health"):
        base = base[: -len("/health")]
    for path in (f"{base}/health/detailed", f"{base}/health"):
        try:
            request = urllib.request.Request(path, method="GET")
            with urllib.request.urlopen(
                request, timeout=_GATEWAY_HEALTH_TIMEOUT
            ) as response:
                if response.status == 200:
                    payload = json.loads(response.read())
                    return True, payload if isinstance(payload, dict) else None
        except Exception:
            continue
    return False, None


_TELEGRAM_BOT_TOKEN_RE = re.compile(r"\d+:[A-Za-z0-9_-]{30,}")
_TELEGRAM_USER_ID_RE = re.compile(r"\d+")
_SLACK_MEMBER_ID_RE = re.compile(r"[UW][A-Z0-9]{2,}")
_RESTART_GENERATION_RE = re.compile(r"[0-9a-f]{16}")
_RESTART_MARKER_NAME = ".messaging-restart-required.json"
_BOT_QR_PLATFORMS = frozenset({"dingtalk", "wecom", "qqbot"})


def _validate_messaging_env_value(platform_id: str, key: str, value: str) -> None:
    """Reject platform credentials that are clearly in the wrong field."""
    if not value:
        return
    if platform_id == "telegram":
        if key == "TELEGRAM_BOT_TOKEN" and not _TELEGRAM_BOT_TOKEN_RE.fullmatch(value):
            raise MessagingValidationError(
                "Telegram bot token must be the complete token from @BotFather, such as 123456789:ABC…"
            )
        if key == "TELEGRAM_ALLOWED_USERS":
            user_ids = [part.strip() for part in value.split(",") if part.strip()]
            if any(not _TELEGRAM_USER_ID_RE.fullmatch(user_id) for user_id in user_ids):
                raise MessagingValidationError(
                    "Telegram allowed users must be comma-separated numeric user IDs."
                )
        return
    if platform_id != "slack":
        return
    if key == "SLACK_BOT_TOKEN" and not value.startswith("xoxb-"):
        raise MessagingValidationError(
            "Slack Bot Token must start with xoxb-. Paste the bot token from OAuth & Permissions."
        )
    if key == "SLACK_APP_TOKEN" and not value.startswith("xapp-"):
        raise MessagingValidationError(
            "Slack App Token must start with xapp-. Paste the app-level token from Basic Information > App-Level Tokens."
        )
    if key == "SLACK_ALLOWED_USERS":
        user_ids = [part.strip() for part in value.split(",") if part.strip()]
        invalid = [
            user_id
            for user_id in user_ids
            if user_id != "*" and not _SLACK_MEMBER_ID_RE.fullmatch(user_id)
        ]
        if invalid:
            raise MessagingValidationError(
                "Slack allowed user IDs must be comma-separated member IDs like U01ABC2DEF3."
            )


# Entries omit fields they don't need to override; the catalog builder fills
# in env_vars from OPTIONAL_ENV_VARS via prefix matching when not specified,
# and pulls required_env from a plugin's PlatformEntry when available.
_PLATFORM_OVERRIDES: dict[str, dict[str, Any]] = {
    "telegram": {
        "name": "Telegram",
        "description": "Run Hermes from Telegram DMs, groups, and topics.",
        "docs_url": "https://core.telegram.org/bots/features#botfather",
        "env_vars": ("TELEGRAM_BOT_TOKEN", "TELEGRAM_ALLOWED_USERS", "TELEGRAM_PROXY"),
        "required_env": ("TELEGRAM_BOT_TOKEN",),
    },
    "discord": {
        "name": "Discord",
        "description": "Connect Hermes to Discord DMs, channels, and threads.",
        "docs_url": "https://discord.com/developers/applications",
        "env_vars": (
            "DISCORD_BOT_TOKEN",
            "DISCORD_ALLOWED_USERS",
        ),
        "required_env": ("DISCORD_BOT_TOKEN",),
    },
    "slack": {
        "name": "Slack",
        "description": "Use Hermes from Slack via Socket Mode. Add allowed Slack member IDs so connected bots can respond.",
        "docs_url": "https://api.slack.com/apps",
        "env_vars": ("SLACK_BOT_TOKEN", "SLACK_APP_TOKEN", "SLACK_ALLOWED_USERS"),
        "required_env": ("SLACK_BOT_TOKEN", "SLACK_APP_TOKEN"),
    },
    "mattermost": {
        "name": "Mattermost",
        "description": "Connect Hermes to Mattermost channels and direct messages.",
        "docs_url": "https://mattermost.com/deploy/",
        "env_vars": ("MATTERMOST_URL", "MATTERMOST_TOKEN", "MATTERMOST_ALLOWED_USERS"),
        "required_env": ("MATTERMOST_URL", "MATTERMOST_TOKEN"),
    },
    "matrix": {
        "name": "Matrix",
        "description": "Use Hermes in Matrix rooms and direct messages.",
        "docs_url": "https://matrix.org/ecosystem/servers/",
        "env_vars": (
            "MATRIX_HOMESERVER",
            "MATRIX_ACCESS_TOKEN",
            "MATRIX_USER_ID",
            "MATRIX_ALLOWED_USERS",
        ),
        "required_env": ("MATRIX_HOMESERVER", "MATRIX_ACCESS_TOKEN", "MATRIX_USER_ID"),
    },
    "signal": {
        "name": "Signal",
        "description": "Connect through a signal-cli REST bridge.",
        "docs_url": "https://github.com/bbernhard/signal-cli-rest-api",
        "env_vars": ("SIGNAL_HTTP_URL", "SIGNAL_ACCOUNT", "SIGNAL_ALLOWED_USERS"),
        "required_env": ("SIGNAL_HTTP_URL", "SIGNAL_ACCOUNT"),
    },
    "whatsapp": {
        "name": "WhatsApp",
        "description": "Use Hermes through the bundled WhatsApp bridge with QR-based auth.",
        "docs_url": "https://github.com/tulir/whatsmeow",
        "env_vars": (
            "WHATSAPP_ENABLED",
            "WHATSAPP_MODE",
            "WHATSAPP_DM_POLICY",
            "WHATSAPP_ALLOWED_USERS",
        ),
        "required_env": (),
    },
    "homeassistant": {
        "name": "Home Assistant",
        "description": "Control your smart home from Hermes via Home Assistant.",
        "docs_url": "https://www.home-assistant.io/docs/authentication/",
        "env_vars": ("HASS_URL", "HASS_TOKEN"),
        "required_env": ("HASS_URL", "HASS_TOKEN"),
    },
    "email": {
        "name": "Email",
        "description": "Talk to Hermes through an IMAP/SMTP mailbox.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/",
        "env_vars": (
            "EMAIL_ADDRESS",
            "EMAIL_PASSWORD",
            "EMAIL_IMAP_HOST",
            "EMAIL_SMTP_HOST",
        ),
        "required_env": (
            "EMAIL_ADDRESS",
            "EMAIL_PASSWORD",
            "EMAIL_IMAP_HOST",
            "EMAIL_SMTP_HOST",
        ),
    },
    "sms": {
        "name": "SMS (Twilio)",
        "description": "Send and receive text messages via Twilio.",
        "docs_url": "https://www.twilio.com/console",
        "env_vars": ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"),
        "required_env": ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"),
    },
    "dingtalk": {
        "name": "DingTalk",
        "description": "Connect Hermes to DingTalk groups (钉钉).",
        "docs_url": "https://open.dingtalk.com/document/orgapp/the-robot-development-process",
        "env_vars": ("DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET"),
        "required_env": ("DINGTALK_CLIENT_ID", "DINGTALK_CLIENT_SECRET"),
    },
    "feishu": {
        "name": "Feishu / Lark",
        "description": "Use Hermes inside Feishu / Lark.",
        "docs_url": "https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/intro",
        "env_vars": (
            "FEISHU_APP_ID",
            "FEISHU_APP_SECRET",
            "FEISHU_ENCRYPT_KEY",
            "FEISHU_VERIFICATION_TOKEN",
        ),
        "required_env": ("FEISHU_APP_ID", "FEISHU_APP_SECRET"),
    },
    "google_chat": {
        "name": "Google Chat",
        "description": "Connect Hermes to Google Chat via Cloud Pub/Sub.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/google_chat",
    },
    "wecom": {
        "name": "WeCom (AI Bot)",
        "description": "Connect a WeCom AI Bot over a persistent WebSocket.",
        "docs_url": "https://work.weixin.qq.com/wework_admin/frame",
        "env_vars": ("WECOM_BOT_ID", "WECOM_SECRET"),
        "required_env": ("WECOM_BOT_ID", "WECOM_SECRET"),
    },
    "wecom_callback": {
        "name": "WeCom (app)",
        "description": "Two-way WeCom integration via callback app.",
        "docs_url": "https://developer.work.weixin.qq.com/document/path/90930",
        "env_vars": (
            "WECOM_CALLBACK_CORP_ID",
            "WECOM_CALLBACK_CORP_SECRET",
            "WECOM_CALLBACK_AGENT_ID",
            "WECOM_CALLBACK_TOKEN",
            "WECOM_CALLBACK_ENCODING_AES_KEY",
        ),
        "required_env": (
            "WECOM_CALLBACK_CORP_ID",
            "WECOM_CALLBACK_CORP_SECRET",
            "WECOM_CALLBACK_AGENT_ID",
        ),
    },
    "weixin": {
        "name": "Weixin / WeChat (Personal)",
        "description": "Connect a personal WeChat account through Tencent's iLink Bot API.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/weixin/",
        "env_vars": ("WEIXIN_ACCOUNT_ID", "WEIXIN_TOKEN", "WEIXIN_BASE_URL"),
        "required_env": ("WEIXIN_ACCOUNT_ID", "WEIXIN_TOKEN"),
    },
    "bluebubbles": {
        "name": "BlueBubbles (iMessage)",
        "description": "Use Hermes through iMessage via a BlueBubbles server.",
        "docs_url": "https://bluebubbles.app/",
        "env_vars": (
            "BLUEBUBBLES_SERVER_URL",
            "BLUEBUBBLES_PASSWORD",
            "BLUEBUBBLES_ALLOWED_USERS",
        ),
        "required_env": ("BLUEBUBBLES_SERVER_URL", "BLUEBUBBLES_PASSWORD"),
    },
    "qqbot": {
        "name": "QQ Bot",
        "description": "Connect Hermes to a QQ Bot from the QQ Open Platform.",
        "docs_url": "https://q.qq.com",
        "env_vars": ("QQ_APP_ID", "QQ_CLIENT_SECRET", "QQ_ALLOWED_USERS"),
        "required_env": ("QQ_APP_ID", "QQ_CLIENT_SECRET"),
    },
    # Teams ships as a platform plugin, so its name/env vars come from the
    # plugin registry. Only the docs link needs an override here so the
    # Channels page can point at the Microsoft Teams setup guide.
    "teams": {
        "description": "Connect Hermes to Microsoft Teams chats via the Bot Framework.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/teams",
    },
    # Bundled platform plugins: name comes from the plugin registry label;
    # give each a human description (the registry's install_hint is a
    # dependency note, not a description) and a docs link.
    "irc": {
        "description": "Relay messages between an IRC channel (or DMs) and Hermes.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/irc",
    },
    "line": {
        "description": "Use Hermes from LINE via the LINE Messaging API webhook.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/line",
    },
    "ntfy": {
        "description": "Chat with Hermes over ntfy push topics (ntfy.sh or self-hosted).",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/ntfy",
    },
    "photon": {
        "description": "Use Hermes through iMessage via Photon's managed Spectrum platform.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/photon",
    },
    "raft": {
        "description": "Join a Raft workspace as an external agent.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/raft",
    },
    "simplex": {
        "description": "Talk to Hermes over SimpleX Chat via a local simplex-chat daemon.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/simplex",
    },
    "yuanbao": {
        "name": "Yuanbao (元宝)",
        "description": "Connect Hermes to Tencent Yuanbao.",
        "docs_url": "",
        "required_env": (),
    },
    "api_server": {
        "name": "API server",
        "description": "Expose Hermes as an OpenAI-compatible HTTP API for tools like Open WebUI.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/",
        "env_vars": (
            "API_SERVER_ENABLED",
            "API_SERVER_KEY",
            "API_SERVER_PORT",
            "API_SERVER_HOST",
            "API_SERVER_MODEL_NAME",
        ),
        "required_env": (),
    },
    "webhook": {
        "name": "Webhooks",
        "description": "Receive events from GitHub, GitLab, and other webhook sources.",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/webhooks/",
        "env_vars": ("WEBHOOK_ENABLED", "WEBHOOK_PORT", "WEBHOOK_SECRET"),
        "required_env": (),
    },
    "msgraph_webhook": {
        "name": "Microsoft Graph Webhook",
        "description": "Receive Microsoft Graph change notifications (Teams meetings, Outlook, …).",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/msgraph-webhook",
        "required_env": (),
    },
    "whatsapp_cloud": {
        "name": "WhatsApp Cloud API",
        "description": "Use Hermes via Meta's hosted WhatsApp Cloud API (no local bridge).",
        "docs_url": "https://hermes-agent.nousresearch.com/docs/user-guide/messaging/whatsapp-cloud",
    },
    "relay": {
        "name": "Relay (experimental)",
        "description": "Generic relay adapter fronted by the Hermes Relay connector.",
        "docs_url": "",
        "required_env": (),
    },
}

# Display order: well-known platforms surface first; unknown plugins fall to
# the end alphabetically.
_PLATFORM_ORDER: tuple[str, ...] = (
    "telegram",
    "discord",
    "slack",
    "mattermost",
    "matrix",
    "whatsapp",
    "signal",
    "bluebubbles",
    "homeassistant",
    "email",
    "sms",
    "dingtalk",
    "feishu",
    "google_chat",
    "wecom",
    "wecom_callback",
    "weixin",
    "qqbot",
    "yuanbao",
    "api_server",
    "webhook",
)

# Display labels for env vars not in OPTIONAL_ENV_VARS (HOME_CHANNEL_*, bridge
# toggles, Twilio, HASS, Email, etc.). Anything missing from OPTIONAL_ENV_VARS
# falls back here so the UI can still render a friendly label.
_MESSAGING_ENV_FALLBACKS: dict[str, dict[str, Any]] = {
    "SIGNAL_HTTP_URL": {
        "description": "signal-cli REST API base URL, e.g. http://127.0.0.1:8080",
        "prompt": "Signal bridge URL",
        "url": "https://github.com/bbernhard/signal-cli-rest-api",
    },
    "SIGNAL_ACCOUNT": {
        "description": "Signal account phone number registered with the bridge",
        "prompt": "Signal account",
    },
    "SIGNAL_ALLOWED_USERS": {
        "description": "Comma-separated Signal users allowed to use the bot",
        "prompt": "Allowed Signal users",
    },
    "WHATSAPP_ENABLED": {
        "description": "Enable the WhatsApp gateway adapter",
        "prompt": "Enable WhatsApp",
        "advanced": True,
    },
    "WHATSAPP_MODE": {
        "description": "WhatsApp bridge mode",
        "prompt": "WhatsApp mode",
        "advanced": True,
    },
    "WHATSAPP_DM_POLICY": {
        "description": "How WhatsApp direct messages are authorized",
        "prompt": "WhatsApp DM policy",
        "advanced": True,
    },
    "WHATSAPP_ALLOWED_USERS": {
        "description": "Comma-separated WhatsApp users allowed to use the bot",
        "prompt": "Allowed WhatsApp users",
    },
    "HASS_URL": {
        "description": "Home Assistant base URL, e.g. https://homeassistant.local:8123",
        "prompt": "Home Assistant URL",
    },
    "HASS_TOKEN": {
        "description": "Long-lived access token from Home Assistant (Profile → Security)",
        "prompt": "Home Assistant access token",
        "password": True,
    },
    "EMAIL_ADDRESS": {
        "description": "Email address to send and receive from",
        "prompt": "Email address",
    },
    "EMAIL_PASSWORD": {
        "description": "Email account password or app password",
        "prompt": "Email password",
        "password": True,
    },
    "EMAIL_IMAP_HOST": {
        "description": "IMAP server host (e.g. imap.gmail.com)",
        "prompt": "IMAP host",
    },
    "EMAIL_SMTP_HOST": {
        "description": "SMTP server host (e.g. smtp.gmail.com)",
        "prompt": "SMTP host",
    },
    "TWILIO_ACCOUNT_SID": {
        "description": "Twilio Account SID",
        "prompt": "Twilio Account SID",
        "url": "https://www.twilio.com/console",
    },
    "TWILIO_AUTH_TOKEN": {
        "description": "Twilio Auth Token",
        "prompt": "Twilio Auth Token",
        "password": True,
    },
    "WECOM_BOT_ID": {"description": "WeCom AI Bot ID", "prompt": "WeCom Bot ID"},
    "WECOM_SECRET": {
        "description": "WeCom AI Bot secret",
        "prompt": "WeCom Secret",
        "password": True,
    },
    "WECOM_CALLBACK_CORP_ID": {
        "description": "WeCom corp ID",
        "prompt": "WeCom Corp ID",
    },
    "WECOM_CALLBACK_CORP_SECRET": {
        "description": "WeCom app corp secret",
        "prompt": "WeCom Corp Secret",
        "password": True,
    },
    "WECOM_CALLBACK_AGENT_ID": {
        "description": "WeCom app agent ID",
        "prompt": "WeCom Agent ID",
    },
    "WECOM_CALLBACK_TOKEN": {
        "description": "WeCom callback verification token",
        "prompt": "WeCom Token",
    },
    "WECOM_CALLBACK_ENCODING_AES_KEY": {
        "description": "WeCom callback AES encoding key",
        "prompt": "WeCom AES Key",
        "password": True,
    },
    "WEIXIN_ACCOUNT_ID": {
        "description": "iLink Bot account ID obtained through QR login in oria-core gateway setup",
        "prompt": "iLink Bot account ID",
    },
    "WEIXIN_TOKEN": {
        "description": "iLink Bot token obtained through QR login in oria-core gateway setup",
        "prompt": "iLink Bot token",
        "password": True,
    },
    "WEIXIN_BASE_URL": {
        "description": "iLink API base URL saved by QR login (default: https://ilinkai.weixin.qq.com)",
        "prompt": "iLink API base URL",
    },
    "FEISHU_APP_ID": {"description": "Feishu / Lark app ID", "prompt": "App ID"},
    "FEISHU_APP_SECRET": {
        "description": "Feishu / Lark app secret",
        "prompt": "App secret",
        "password": True,
    },
    "FEISHU_ENCRYPT_KEY": {
        "description": "Feishu / Lark encrypt key",
        "prompt": "Encrypt key",
        "password": True,
    },
    "FEISHU_VERIFICATION_TOKEN": {
        "description": "Feishu / Lark verification token",
        "prompt": "Verification token",
        "password": True,
    },
    "DINGTALK_CLIENT_ID": {
        "description": "DingTalk client ID (App key)",
        "prompt": "Client ID",
    },
    "DINGTALK_CLIENT_SECRET": {
        "description": "DingTalk client secret (App secret)",
        "prompt": "Client secret",
        "password": True,
    },
}


def _messaging_platform_catalog() -> tuple[dict[str, Any], ...]:
    """Build the messaging catalog from the gateway's Platform enum + plugin registry.

    Built-in platforms come from ``gateway.config.Platform`` (LOCAL is excluded).
    Plugin platforms come from ``gateway.platform_registry.plugin_entries()``,
    which lets newly installed adapters (e.g. IRC) appear without a code change
    here. Per-platform UI metadata (description, docs URL, env-var picks) lives
    in :data:`_PLATFORM_OVERRIDES`; anything not overridden gets reasonable
    defaults derived from the platform id and required_env.
    """
    from gateway.config import Platform

    # Resolve plugin entries FIRST. Plugin platforms (irc, ntfy, photon, …)
    # leak into ``Platform.__members__`` as pseudo-members the moment any
    # earlier code path calls ``Platform("<plugin id>")`` — and iterating the
    # enum first would then claim them with no plugin metadata, rendering
    # nameless "Irc"/"Ntfy" cards with empty descriptions on the Channels
    # page while the real label/install-hint sat unused in the registry.
    plugin_map: dict[str, Any] = {}
    try:
        # Plugin discovery only runs as a side effect of importing
        # model_tools; this server process doesn't do that, so trigger it
        # explicitly (idempotent) or plugin_entries() is empty here and
        # every plugin platform renders nameless.
        from oria_core_cli.plugins import discover_plugins

        discover_plugins()
        from gateway.platform_registry import platform_registry

        for plugin_entry in platform_registry.plugin_entries():
            plugin_map[plugin_entry.name] = plugin_entry
    except Exception:
        _log.debug("plugin platform registry unavailable", exc_info=True)

    seen: set[str] = set()
    entries: list[dict[str, Any]] = []

    for member in Platform.__members__.values():
        if member.value == "local":
            continue
        if member.value in seen:
            continue
        seen.add(member.value)
        entries.append(_build_catalog_entry(member.value, plugin_map.get(member.value)))

    for name, plugin_entry in plugin_map.items():
        if name in seen:
            continue
        seen.add(name)
        entries.append(_build_catalog_entry(name, plugin_entry))

    order = {pid: idx for idx, pid in enumerate(_PLATFORM_ORDER)}
    entries.sort(
        key=lambda e: (order.get(e["id"], len(_PLATFORM_ORDER)), e["name"].lower())
    )
    return tuple(entries)


# Cross-cutting gateway / relay knobs stay on the Keys → Settings tab even though
# they use the ``messaging`` category in OPTIONAL_ENV_VARS. Platform-scoped vars
# (``DISCORD_*``, ``MATRIX_*``, …) are owned by the Messaging UI instead.
_MESSAGING_KEYS_PAGE_KEYS = frozenset({
    "GATEWAY_ALLOW_ALL_USERS",
    "GATEWAY_PROXY_KEY",
    "GATEWAY_PROXY_URL",
})


def _platform_env_prefixes(platform_id: str) -> tuple[str, ...]:
    """Env-var prefixes owned by a messaging platform card."""
    aliases: dict[str, tuple[str, ...]] = {
        "email": ("EMAIL_",),
        "homeassistant": ("HASS_",),
        "qqbot": ("QQ_", "QQBOT_"),
        "sms": ("TWILIO_",),
        "wecom": ("WECOM_BOT_", "WECOM_SECRET"),
        "wecom_callback": ("WECOM_CALLBACK_",),
    }
    if platform_id in aliases:
        return aliases[platform_id]
    return (platform_id.upper().replace("-", "_") + "_",)


# Which per-platform knobs the setup UI hides, and why: see
# oria_core_cli/setup_hidden_env.py. Shared with the `hermes setup gateway`
# wizard so the surfaces ask for the same things.
from oria_core_cli.setup_hidden_env import (
    is_setup_hidden_env as _is_setup_hidden_env,
)


def _discover_platform_env_vars(platform_id: str) -> tuple[str, ...]:
    """All messaging-category env vars for a platform (override + plugin + prefix)."""
    prefixes = _platform_env_prefixes(platform_id)
    keys: list[str] = []
    for name, info in OPTIONAL_ENV_VARS.items():
        if info.get("category") != "messaging":
            continue
        if name in _MESSAGING_KEYS_PAGE_KEYS:
            continue
        if _is_setup_hidden_env(name):
            continue
        if not any(name.startswith(prefix) for prefix in prefixes):
            continue
        keys.append(name)
    return tuple(sorted(set(keys)))


def _merge_platform_env_vars(
    platform_id: str,
    override: dict[str, Any],
    plugin_entry: Any | None,
) -> tuple[str, ...]:
    """Canonical env-var list for a messaging platform card.

    Required credentials always survive: a platform that genuinely needs one of
    the hidden-suffix vars to connect keeps it, since hiding a required field
    would make the platform unconfigurable.
    """
    discovered = _discover_platform_env_vars(platform_id)
    if "env_vars" in override:
        explicit = tuple(
            key for key in override["env_vars"] if not _is_setup_hidden_env(key)
        )
        return tuple(dict.fromkeys((*explicit, *discovered)))
    if plugin_entry is not None and plugin_entry.required_env:
        return tuple(dict.fromkeys((*tuple(plugin_entry.required_env), *discovered)))
    return discovered


def _build_catalog_entry(
    platform_id: str, plugin_entry: Any | None = None
) -> dict[str, Any]:
    override = _PLATFORM_OVERRIDES.get(platform_id, {})

    env_vars = _merge_platform_env_vars(platform_id, override, plugin_entry)

    if "required_env" in override:
        required_env = tuple(override["required_env"])
    elif plugin_entry is not None:
        required_env = tuple(plugin_entry.required_env or ())
    else:
        required_env = ()

    if override.get("name"):
        name = override["name"]
    elif plugin_entry is not None and plugin_entry.label:
        name = plugin_entry.label
    else:
        name = platform_id.replace("_", " ").title()

    description = override.get("description")
    if not description and plugin_entry is not None:
        description = plugin_entry.install_hint or ""

    return {
        "id": platform_id,
        "name": name,
        "description": description or "",
        "docs_url": override.get("docs_url", ""),
        "env_vars": env_vars,
        "required_env": required_env,
    }


def _catalog_lookup(platform_id: str) -> dict[str, Any] | None:
    for entry in _messaging_platform_catalog():
        if entry["id"] == platform_id:
            return entry
    return None


def _messaging_env_info(key: str) -> dict[str, Any]:
    info = OPTIONAL_ENV_VARS.get(key) or _MESSAGING_ENV_FALLBACKS.get(key) or {}
    is_password = bool(info.get("password", False))
    return {
        "description": info.get("description", ""),
        "prompt": info.get("prompt", key),
        "help": info.get("help", ""),
        "url": info.get("url"),
        "is_password": is_password,
        "is_list": not is_password and bool(_ALLOWLIST_KEY_RE.search(key)),
        "advanced": info.get("advanced", False),
    }


def _gateway_platform_config(platform_id: str):
    from gateway.config import Platform, load_gateway_config

    config = load_gateway_config()
    platform = Platform(platform_id)
    platform_config = config.platforms.get(platform)
    return config, platform, platform_config


def check_onboarding_paths(profile):
    """Check before entering profile_scope (which can hydrate sources) and under the fence."""
    from oria_core_cli.profiles import get_profile_dir
    from pm.filesystem import is_junction

    home = get_profile_dir(profile)
    root = get_profile_dir("default")
    if (
        not home.is_absolute()
        or ".." in home.parts
        or not home.is_dir()
        or any(p.is_symlink() or is_junction(p) for p in (root, home.parent, home))
    ):
        raise ValueError("Unsafe Profile")
    for path in (
        home / ".env",
        home / "config.yaml",
        _restart_marker_path(home),
        home / ".provider-references.lock",
        home / ".env.lock",
        home / "gateway_state.json",
        home / "gateway.json",
    ):
        if path.is_symlink() or (
            path.exists() and (not path.is_file() or path.stat().st_nlink != 1)
        ):
            raise ValueError("Unsafe settings path")
    # Both layouts are consulted on startup. Check before load_config can
    # initialize the Profile or PairingStore can merge the two directories.
    for path in (home / "platforms", home / "platforms/pairing", home / "pairing"):
        if path.is_symlink() or is_junction(path) or (path.exists() and not path.is_dir()):
            raise ValueError("Unsafe pairing directory")
    return home


def _restart_marker_path(profile_home: Path) -> Path:
    return Path(profile_home) / _RESTART_MARKER_NAME


def _runtime_fingerprint(runtime: object) -> dict[str, object] | None:
    if not isinstance(runtime, dict):
        return None
    pid = runtime.get("pid")
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return None
    start_time = runtime.get("start_time")
    if not isinstance(start_time, (int, float)) or isinstance(start_time, bool):
        start_time = None
    updated_at = runtime.get("updated_at")
    return {
        "pid": pid,
        "start_time": start_time,
        "updated_at": updated_at if isinstance(updated_at, str) else None,
    }


def _read_restart_markers(profile_home: Path) -> dict[str, dict[str, object]]:
    path = _restart_marker_path(profile_home)
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {}
    raw_platforms = payload.get("platforms") if isinstance(payload, dict) else None
    if not isinstance(raw_platforms, dict):
        return {}
    markers: dict[str, dict[str, object]] = {}
    for platform_id, marker in raw_platforms.items():
        if (
            not isinstance(platform_id, str)
            or not isinstance(marker, dict)
            or _RESTART_GENERATION_RE.fullmatch(str(marker.get("generation") or ""))
            is None
        ):
            continue
        prior_runtime = marker.get("prior_runtime")
        if prior_runtime is not None and not isinstance(prior_runtime, dict):
            prior_runtime = None
        markers[platform_id] = {
            "generation": str(marker["generation"]),
            "accepted": marker.get("accepted") is True,
            "prior_runtime": prior_runtime,
        }
    return markers


def _write_restart_markers(
    profile_home: Path, markers: dict[str, dict[str, object]]
) -> None:
    from utils import atomic_write_text

    atomic_write_text(
        _restart_marker_path(profile_home),
        json.dumps(
            {"version": 1, "platforms": markers},
            sort_keys=True,
            separators=(",", ":"),
        )
        + "\n",
        preserve_mode=True,
        create_mode=0o600,
    )


def _mark_restart_required(
    profile_home: Path, platform_id: str, runtime: dict | None
) -> str:
    """Record a new exact mutation generation. Caller holds the Profile fence."""

    markers = _read_restart_markers(profile_home)
    generation = secrets.token_hex(8)
    markers[platform_id] = {
        "generation": generation,
        "accepted": False,
        "prior_runtime": _runtime_fingerprint(runtime),
    }
    _write_restart_markers(profile_home, markers)
    return generation


def _runtime_is_fresh_after_restart(
    marker: dict[str, object],
    runtime: dict | None,
    *,
    gateway_running: bool,
) -> bool:
    if marker.get("accepted") is not True or not gateway_running:
        return False
    if not isinstance(runtime, dict) or runtime.get("gateway_state") != "running":
        return False
    current = _runtime_fingerprint(runtime)
    if current is None:
        return False
    prior = marker.get("prior_runtime")
    if not isinstance(prior, dict):
        return True
    if current["pid"] != prior.get("pid"):
        return True
    current_start = current.get("start_time")
    prior_start = prior.get("start_time")
    return (
        current_start is not None
        and prior_start is not None
        and current_start != prior_start
    )


def _active_restart_generations(
    profile_home: Path,
    runtime: dict | None,
    *,
    gateway_running: bool,
) -> dict[str, str]:
    """Return pending generations, clearing only proven fresh runtime owners."""

    markers = _read_restart_markers(profile_home)
    changed = False
    for platform_id, marker in list(markers.items()):
        if _runtime_is_fresh_after_restart(
            marker, runtime, gateway_running=gateway_running
        ):
            del markers[platform_id]
            changed = True
    if changed:
        _write_restart_markers(profile_home, markers)
    return {
        platform_id: str(marker["generation"])
        for platform_id, marker in markers.items()
    }


def _messaging_platform_payload(
    entry: dict[str, Any],
    env_on_disk: dict[str, str],
    runtime: dict | None,
    scoped: bool = False,
    profile_home: Optional[Path] = None,
    health_probe: Callable[[], tuple[bool, dict | None]] | None = (
        _probe_gateway_health if _GATEWAY_HEALTH_URL else None
    ),
    pid_probe: Callable[..., int | None] = get_running_pid_cached,
    runtime_reader: Callable[..., dict | None] = read_runtime_status,
    runtime_pid_probe: Callable[..., int | None] = get_runtime_status_running_pid,
    liveness: GatewayLiveness | None = None,
    restart_generation: str | None = None,
    include_restart_generation: bool = False,
) -> dict[str, Any]:
    platform_id = entry["id"]
    runtime_platforms = runtime.get("platforms") if runtime else {}
    runtime_platform = (
        runtime_platforms.get(platform_id, {})
        if isinstance(runtime_platforms, dict)
        else {}
    )
    # Same shared ladder /api/status uses. Before this was unified, the two
    # endpoints disagreed on the same page load — the sidebar strip read
    # "running" (it probed GATEWAY_HEALTH_URL and scoped to the requested
    # profile) while the Channels page rendered "The gateway is not running"
    # (it did neither). Cross-container, profile-scoped, and
    # launch-service-managed deployments each hit that split.
    #
    # profile_home is passed when the request was scoped to a named profile:
    # gateway/status readers resolve process-level paths and do NOT follow the
    # ORIA_CORE_HOME contextvar override (#56986 / #69143), so the profile's
    # directory has to be handed over explicitly or messaging silently reports
    # another profile's gateway (#71211).
    if liveness is None:
        liveness = resolve_gateway_liveness(
            profile_dir=profile_home,
            runtime=runtime,
            health_probe=health_probe,
            pid_probe=pid_probe,
            runtime_reader=runtime_reader,
            runtime_pid_probe=runtime_pid_probe,
        )
    gateway_running = liveness.running
    env_vars = []

    for key in entry["env_vars"]:
        # When profile-scoped, judge only the profile's own .env — the
        # dashboard process's os.environ carries the ROOT install's .env
        # (loaded at startup) and would falsely report the root credentials
        # as the profile's.
        value = env_on_disk.get(key) or ("" if scoped else os.getenv(key, ""))
        env_vars.append({
            "key": key,
            "required": key in entry["required_env"],
            "is_set": bool(value) or bool(str(get_secret_source_values(profile_home or get_env_path().parent).get(key) or "").strip()),
            "value": value if _messaging_env_info(key).get("is_list") else None,
            "redacted_value": redact_key(value) if value else None,
            **_messaging_env_info(key),
        })

    source_keys = {key for key, value in get_secret_source_values(profile_home or get_env_path().parent).items() if str(value).strip()}
    enabled, configured, home_channel = _platform_enablement(platform_id, entry, env_on_disk, scoped, source_keys)
    enabled_explicit = isinstance((load_config().get("platforms") or {}).get(platform_id), dict) and "enabled" in (load_config().get("platforms") or {}).get(platform_id, {})
    state = (
        runtime_platform.get("state") if isinstance(runtime_platform, dict) else None
    )
    runtime_gateway_state = (
        runtime.get("gateway_state") if isinstance(runtime, dict) else None
    )
    runtime_gateway_error = (
        runtime.get("exit_reason") if isinstance(runtime, dict) else None
    )
    runtime_connected = state == "connected"
    # Auto-enabled-by-env parity with the gateway runtime: the gateway's
    # env-override layer (gateway/config.py _apply_env_overrides) turns
    # platforms on purely from credentials in the process environment — the
    # standard CLI setup keeps secrets in .env and never writes an explicit
    # ``platforms.<id>.enabled`` line. Only platforms that actually gate on
    # credentials participate: an empty ``required_env`` (whatsapp QR auth,
    # api_server, yuanbao, several connector plugins) makes ``configured``
    # vacuously true, and those platforms are enabled through config.yaml or
    # connector flows instead — promoting them would report "pending
    # restart" for channels the user never set up. An explicit
    # ``enabled: false`` keeps user precedence over both the env layer and a
    # possibly stale runtime entry.
    env_gated = bool(entry.get("required_env"))
    if not enabled and not enabled_explicit:
        enabled = (configured and env_gated) or runtime_connected
    if not enabled:
        state = "disabled"
    elif not configured:
        state = "not_configured"
    elif gateway_running and not state:
        state = "pending_restart"
    elif (
        not gateway_running and not state and runtime_gateway_state == "startup_failed"
    ):
        state = "startup_failed"
    elif not gateway_running and not state:
        state = "gateway_stopped"

    error_code = (
        runtime_platform.get("error_code")
        if isinstance(runtime_platform, dict)
        else None
    )
    error_message = (
        runtime_platform.get("error_message")
        if isinstance(runtime_platform, dict)
        else None
    )
    if state == "startup_failed":
        error_code = error_code or "startup_failed"
        error_message = error_message or runtime_gateway_error
    if restart_generation is not None and enabled and configured and gateway_running:
        # A previously-connected runtime is stale after a durable credential or
        # enablement mutation. Only an accepted restart plus a fresh runtime
        # fingerprint may restore the live connection state.
        state = "pending_restart"
        error_code = None
        error_message = None

    whatsapp_setup = None
    if platform_id == "whatsapp":
        whatsapp_mode = (
            env_on_disk.get("WHATSAPP_MODE")
            or ("" if scoped else os.getenv("WHATSAPP_MODE", ""))
        ).strip()
        allowed_users_value = (
            env_on_disk.get("WHATSAPP_ALLOWED_USERS")
            or ("" if scoped else os.getenv("WHATSAPP_ALLOWED_USERS", ""))
        ).strip()
        whatsapp_setup = {
            "mode": whatsapp_mode if whatsapp_mode in {"bot", "self-chat"} else "",
            "allowed_users_set": bool(allowed_users_value),
            "home_channel_set": bool(home_channel),
        }

    payload = {
        "id": platform_id,
        "name": entry["name"],
        "description": entry["description"],
        "docs_url": entry["docs_url"],
        "enabled": enabled,
        "configured": configured,
        "gateway_running": gateway_running,
        "state": state,
        "error_code": error_code,
        "error_message": error_message,
        "updated_at": (
            runtime_platform.get("updated_at")
            if isinstance(runtime_platform, dict)
            else None
        ),
        "home_channel": home_channel,
        "env_vars": env_vars,
    }
    if whatsapp_setup is not None:
        payload["whatsapp_setup"] = whatsapp_setup
    if include_restart_generation:
        payload["restart_generation"] = restart_generation
    return payload


def _write_platform_enabled(platform_id: str, enabled: bool) -> None:
    write_platform_config_field(platform_id, "enabled", enabled)


@contextmanager
def profile_scope(profile: str | None, *, allow_current_alias: bool = True):
    """Bind config/env reads to one validated Profile for one synchronous call."""
    requested = (profile or "").strip()
    from oria_core_constants import (
        get_oria_core_home,
        reset_oria_core_home_override,
        set_oria_core_home_override,
    )
    from oria_core_cli.profiles import (
        get_profile_dir,
        profile_exists,
        validate_profile_name,
    )

    token = None
    if not requested or (allow_current_alias and requested.lower() == "current"):
        profile_dir = get_oria_core_home()
        scoped_dir = None
    else:
        validate_profile_name(requested)
        if not profile_exists(requested):
            raise FileNotFoundError(f"Profile '{requested}' does not exist.")
        profile_dir = get_profile_dir(requested)
        token = set_oria_core_home_override(str(profile_dir))
        scoped_dir = profile_dir
    try:
        # Hydration can fail before a secret scope exists (e.g. unavailable
        # vault). The next request must still see its own Profile home.
        from agent.secret_scope import build_profile_secret_scope, set_secret_scope, reset_secret_scope
        from oria_core_cli.env_loader import hydrate_profile_secret_sources
        from tui_gateway.launch_profile_policy import launch_secret_scope
        home = Path(get_oria_core_home())
        if scoped_dir is not None:
            hydrate_profile_secret_sources(home)
            values = build_profile_secret_scope(home)
        else:
            values = launch_secret_scope(home)
        secret_token = set_secret_scope(values, profile_home=str(home))
        try:
            yield scoped_dir
        finally:
            reset_secret_scope(secret_token)
    finally:
        if token is not None:
            reset_oria_core_home_override(token)


def read_profile_runtime_status(
    scoped_dir: Path | None,
    *,
    runtime_reader: Callable[..., dict | None] = read_runtime_status,
) -> dict | None:
    return (
        runtime_reader(path=scoped_dir / "gateway_state.json")
        if scoped_dir is not None
        else runtime_reader()
    )


def _inventory_field_key(platform_id: str, env_key: str) -> str:
    prefixes = {
        "homeassistant": ("HASS_",),
        "qqbot": ("QQBOT_", "QQ_"),
        "sms": ("TWILIO_",),
        "wecom_callback": ("WECOM_CALLBACK_",),
        "wecom": ("WECOM_",),
    }.get(platform_id, (platform_id.upper().replace("-", "_") + "_",))
    suffix = next(
        (env_key[len(prefix) :] for prefix in prefixes if env_key.startswith(prefix)),
        env_key,
    )
    return (suffix or env_key).lower()


_SENSITIVE_PUBLIC_ERROR_RE = re.compile(
    r"(?:\b(?:authorization|bearer|credential|password|secret|token)\b|"
    r"[A-Z][A-Z0-9]+_[A-Z0-9_]+|(?:https?|wss?)://|"
    r"(?:^|[^A-Za-z0-9])(?:\\\\|//)[^\\/\s]+[\\/]|"
    r"(?:^|[^A-Za-z0-9])(?:/|~/|\.\.?/)(?:[^\s]+)|"
    r"(?:^|[^A-Za-z0-9])[A-Za-z]:\\|=)",
    re.IGNORECASE,
)
_CREDENTIAL_VALUE_RE = re.compile(
    r"(?:xox[abprs]-[A-Za-z0-9-]{6,}|"
    r"\d{5,}:[A-Za-z0-9_-]{20,}|"
    r"(?:sk|pk|rk|ghp|github_pat)[-_][A-Za-z0-9_-]{12,}|"
    r"AIza[A-Za-z0-9_-]{20,}|"
    r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|"
    r"[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}|"
    r"[A-Za-z0-9+/=_-]{40,})",
    re.IGNORECASE,
)
_RAW_ENV_IDENTIFIER_RE = re.compile(r"\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b")
_PUBLIC_FIELD_PATH_RE = re.compile(
    r"(^|[\s(])(?:"
    r"(?:/|~/|\.\.?/)[^\s,;)]*|"
    r"[A-Za-z]:\\[^\s,;)]*)"
)
_PUBLIC_FIELD_BACKSLASH_UNC_RE = re.compile(
    r"(^|[^A-Za-z0-9])\\\\[^\\\s]+\\[^\s,;)]*"
)
_PUBLIC_FIELD_FORWARD_UNC_RE = re.compile(
    r"(^|[^A-Za-z0-9:])//[^/\s]+/[^\s,;)]*"
)


def _public_field_text(
    value: object,
    fallback: str,
    *,
    raw_identifier: str | None = None,
) -> str:
    text = str(value or fallback)
    if _CREDENTIAL_VALUE_RE.search(text):
        return fallback
    text = _RAW_ENV_IDENTIFIER_RE.sub(
        lambda match: match.group(0).replace("_", " ").lower(), text
    )
    if raw_identifier:
        text = re.sub(
            rf"\b{re.escape(raw_identifier)}\b",
            raw_identifier.replace("_", " ").lower(),
            text,
        )
    text = _PUBLIC_FIELD_BACKSLASH_UNC_RE.sub(
        lambda match: f"{match.group(1)}configured location", text
    )
    text = _PUBLIC_FIELD_FORWARD_UNC_RE.sub(
        lambda match: f"{match.group(1)}configured location", text
    )
    return _PUBLIC_FIELD_PATH_RE.sub(
        lambda match: f"{match.group(1)}configured location", text
    )


def _inventory_field(platform_id: str, field: dict[str, Any]) -> dict[str, Any]:
    raw_key = str(field["key"])
    public_key = _inventory_field_key(platform_id, raw_key)
    label_fallback = public_key.replace("_", " ").capitalize()
    prompt = field.get("prompt")
    label_source = label_fallback if prompt == raw_key else prompt
    return {
        "key": public_key,
        "label": _public_field_text(
            label_source, label_fallback, raw_identifier=raw_key
        ),
        "description": _public_field_text(
            field.get("description"), "", raw_identifier=raw_key
        ),
        "required": bool(field.get("required")),
        "advanced": bool(field.get("advanced")),
        "is_set": bool(field.get("is_set")),
    }


def _public_error_message(
    value: object,
    *,
    sensitive_values: Iterable[str] = (),
) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    if (
        len(value) > 240
        or any(character in value for character in ("\n", "\r", "\0"))
        or _SENSITIVE_PUBLIC_ERROR_RE.search(value)
        or _CREDENTIAL_VALUE_RE.search(value)
        or any(secret and secret in value for secret in sensitive_values)
    ):
        return "Channel reported an error. Review gateway logs for details."
    return value


def _inventory_platform(
    payload: dict[str, Any],
    *,
    sensitive_values: Iterable[str] = (),
) -> dict[str, Any]:
    platform_id = str(payload["id"])
    raw_state = payload.get("state")
    state = (
        raw_state
        if isinstance(raw_state, str)
        and re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", raw_state)
        else None
    )
    fields = [
        _inventory_field(platform_id, field)
        for field in payload.get("env_vars", [])
        if isinstance(field, dict) and isinstance(field.get("key"), str)
    ]
    keys = [field["key"] for field in fields]
    if len(keys) != len(set(keys)):
        raise RuntimeError(
            f"Messaging platform '{platform_id}' has duplicate public field keys"
        )
    raw_generation = payload.get("restart_generation")
    restart_generation = (
        raw_generation
        if isinstance(raw_generation, str)
        and _RESTART_GENERATION_RE.fullmatch(raw_generation) is not None
        else None
    )
    inventory = {
        "id": platform_id,
        "name": str(payload["name"]),
        "enabled": bool(payload["enabled"]),
        "configured": bool(payload["configured"]),
        "state": state,
        "gateway_running": bool(payload["gateway_running"]),
        "restart_generation": restart_generation,
        "error_message": _public_error_message(
            payload.get("error_message"), sensitive_values=sensitive_values
        ),
        "fields": fields,
    }
    if payload.get("qr_available") is True and (
        platform_id == "feishu" or platform_id in _BOT_QR_PLATFORMS
    ):
        inventory["qr_available"] = True
    if platform_id == "whatsapp" and not inventory["configured"] and not inventory["enabled"]:
        # Desktop-only inventory. A missing or older onboarding module must
        # never break manual configuration or the rest of the catalog.
        try:
            from tui_gateway.whatsapp_onboarding import bridge_command

            bridge_command()
        except Exception:
            inventory["qr_available"] = False
        else:
            inventory["qr_available"] = True
    return inventory


def _list_platform_payloads(
    profile: str | None,
    *,
    allow_current_alias: bool = True,
    health_url: str | None = _GATEWAY_HEALTH_URL,
    health_probe: Callable[[], tuple[bool, dict | None]] = _probe_gateway_health,
    pid_probe: Callable[..., int | None] = get_running_pid_cached,
    runtime_reader: Callable[..., dict | None] = read_runtime_status,
    runtime_pid_probe: Callable[..., int | None] = get_runtime_status_running_pid,
) -> tuple[Path | None, list[dict[str, Any]]]:
    with profile_scope(profile, allow_current_alias=allow_current_alias) as scoped_dir:
        from oria_core_constants import get_oria_core_home

        profile_home = Path(get_oria_core_home())
        with profile_mutation_fence(profile_home):
            env_on_disk = load_env()
            runtime = read_profile_runtime_status(
                scoped_dir, runtime_reader=runtime_reader
            )
            liveness = resolve_gateway_liveness(
                profile_dir=scoped_dir,
                runtime=runtime,
                health_probe=health_probe if health_url else None,
                pid_probe=pid_probe,
                runtime_reader=runtime_reader,
                runtime_pid_probe=runtime_pid_probe,
            )
            generations = _active_restart_generations(
                profile_home,
                runtime,
                gateway_running=liveness.running,
            )
            platforms = [
                _messaging_platform_payload(
                    entry,
                    env_on_disk,
                    runtime,
                    scoped=scoped_dir is not None,
                    profile_home=scoped_dir,
                    health_probe=health_probe if health_url else None,
                    pid_probe=pid_probe,
                    runtime_reader=runtime_reader,
                    runtime_pid_probe=runtime_pid_probe,
                    liveness=liveness,
                    restart_generation=generations.get(str(entry["id"])),
                    include_restart_generation=not allow_current_alias,
                )
                for entry in _messaging_platform_catalog()
            ]
            return scoped_dir, platforms


def list_messaging_platforms(profile: str | None) -> dict[str, object]:
    """Return the narrow secret-free inventory for one runtime Profile."""
    from agent.secret_scope import current_secret_scope
    from oria_core_cli.config_backend import ConfigBackendUnavailable

    _, platforms = _list_platform_payloads(profile, allow_current_alias=False)
    with profile_scope(profile, allow_current_alias=False) as home:
        sensitive_values = {
            str(value)
            for source in (load_env(), current_secret_scope() or {})
            for value in source.values()
            if isinstance(value, str) and value
        }

        for platform in platforms:
            if platform["configured"] or platform["enabled"]:
                continue
            try:
                if platform["id"] == "feishu":
                    from tui_gateway.feishu_onboarding import check_fields, check_target

                    check_fields(field["key"] for field in platform["env_vars"])
                    check_target(home, profile or "default")
                elif platform["id"] in _BOT_QR_PLATFORMS:
                    from tui_gateway import bot_onboarding

                    bot_onboarding.check_target(home, profile or "default", platform["id"])
                else:
                    continue
            except (Exception, ConfigBackendUnavailable):
                continue  # Keep manual setup available if preflight fails.
            platform["qr_available"] = True
    sensitive_values.update(
        value
        for platform in platforms
        for field in platform["env_vars"]
        if (value := os.getenv(field["key"]))
    )
    store = pairing_store(profile, allow_current_alias=False)
    return {
        "profile": profile or "default",
        "platforms": [
            _inventory_platform(platform, sensitive_values=sensitive_values)
            for platform in platforms
        ],
        "pending_pairing_count": len(store.list_pending()),
    }


def list_messaging_platforms_http(
    profile: str | None,
    *,
    gateway_start_command: str,
    health_url: str | None = _GATEWAY_HEALTH_URL,
    health_probe: Callable[[], tuple[bool, dict | None]] = _probe_gateway_health,
    pid_probe: Callable[..., int | None] = get_running_pid_cached,
    runtime_reader: Callable[..., dict | None] = read_runtime_status,
    runtime_pid_probe: Callable[..., int | None] = get_runtime_status_running_pid,
) -> dict[str, object]:
    """Return the existing dashboard payload byte-for-byte compatible in shape."""
    _, platforms = _list_platform_payloads(
        profile,
        health_url=health_url,
        health_probe=health_probe,
        pid_probe=pid_probe,
        runtime_reader=runtime_reader,
        runtime_pid_probe=runtime_pid_probe,
    )
    with profile_scope(profile):
        env_path = str(get_env_path())
    return {
        "env_path": env_path,
        "gateway_start_command": gateway_start_command,
        "platforms": platforms,
    }


def test_messaging_platform_state(
    platform_id: str,
    profile: str | None,
    *,
    allow_current_alias: bool = True,
    health_url: str | None = _GATEWAY_HEALTH_URL,
    health_probe: Callable[[], tuple[bool, dict | None]] = _probe_gateway_health,
    pid_probe: Callable[..., int | None] = get_running_pid_cached,
    runtime_reader: Callable[..., dict | None] = read_runtime_status,
    runtime_pid_probe: Callable[..., int | None] = get_runtime_status_running_pid,
) -> dict[str, object]:
    with profile_scope(profile, allow_current_alias=allow_current_alias) as scoped_dir:
        from oria_core_constants import get_oria_core_home

        entry = _catalog_lookup(platform_id)
        if entry is None:
            raise KeyError(platform_id)
        profile_home = Path(get_oria_core_home())
        with profile_mutation_fence(profile_home):
            env_on_disk = load_env()
            runtime = read_profile_runtime_status(
                scoped_dir, runtime_reader=runtime_reader
            )
            liveness = resolve_gateway_liveness(
                profile_dir=scoped_dir,
                runtime=runtime,
                health_probe=health_probe if health_url else None,
                pid_probe=pid_probe,
                runtime_reader=runtime_reader,
                runtime_pid_probe=runtime_pid_probe,
            )
            generations = _active_restart_generations(
                profile_home,
                runtime,
                gateway_running=liveness.running,
            )
            payload = _messaging_platform_payload(
                entry,
                env_on_disk,
                runtime,
                scoped=scoped_dir is not None,
                profile_home=scoped_dir,
                health_probe=health_probe if health_url else None,
                pid_probe=pid_probe,
                runtime_reader=runtime_reader,
                runtime_pid_probe=runtime_pid_probe,
                liveness=liveness,
                restart_generation=generations.get(platform_id),
                include_restart_generation=not allow_current_alias,
            )
    if not payload["enabled"]:
        return {
            "ok": False,
            "state": payload["state"],
            "message": f"{entry['name']} is disabled. Enable it, then restart the gateway.",
        }
    if not payload["configured"]:
        missing = [
            field["key"]
            for field in payload["env_vars"]
            if field["required"] and not field["is_set"]
        ]
        return {
            "ok": False,
            "state": payload["state"],
            "message": (
                f"Missing required setup: {', '.join(missing)}"
                if missing
                else "Platform setup is incomplete."
            ),
        }
    if not payload["gateway_running"]:
        return {
            "ok": False,
            "state": payload["state"],
            "message": "Gateway is not running. Restart the gateway to connect this platform.",
        }
    if payload["state"] == "connected":
        return {
            "ok": True,
            "state": payload["state"],
            "message": f"{entry['name']} is connected.",
        }
    if payload.get("error_message"):
        return {
            "ok": False,
            "state": payload["state"],
            "message": payload["error_message"],
        }
    return {
        "ok": False,
        "state": payload["state"],
        "message": "Setup looks complete, but the gateway has not reported a connection yet. Restart the gateway.",
    }


def _public_platform_field_map(entry: dict[str, Any]) -> dict[str, str]:
    fields: dict[str, str] = {}
    for env_key in entry["env_vars"]:
        field_id = _inventory_field_key(str(entry["id"]), str(env_key))
        if field_id in fields:
            raise MessagingValidationError("Channel field identifiers are ambiguous")
        fields[field_id] = str(env_key)
    return fields


def _multiplex_update_conflict(
    profile: str, platform_id: str, enabled: bool | None
) -> bool:
    """Reject secondary Profile listener ownership before any durable write."""
    if enabled is not True or profile == "default":
        return False
    from gateway.config import PORT_BINDING_PLATFORM_VALUES, load_gateway_config

    if platform_id not in PORT_BINDING_PLATFORM_VALUES:
        return False
    with profile_scope("default", allow_current_alias=False):
        return bool(load_gateway_config().multiplex_profiles)


def update_messaging_platform(
    *,
    profile: str,
    platform_id: str,
    enabled: bool | None,
    fields: dict[str, str],
    clear_fields: list[str],
) -> dict[str, object]:
    """Apply one exact Profile/platform update without exposing raw env keys."""
    entry = _catalog_lookup(platform_id)
    if entry is None:
        raise MessagingValidationError("Unknown messaging platform")
    field_map = _public_platform_field_map(entry)
    if len(clear_fields) != len(set(clear_fields)):
        raise MessagingValidationError("Channel clear fields must be unique")
    if set(fields) & set(clear_fields):
        raise MessagingValidationError(
            "A channel field cannot be set and cleared together"
        )
    if any(field_id not in field_map for field_id in (*fields, *clear_fields)):
        raise MessagingValidationError("Channel update contains an unsupported field")

    prepared: list[tuple[str, str, str]] = []
    for field_id, value in fields.items():
        if not value.isascii() or not value.isprintable():
            raise MessagingValidationError(
                "Channel field values must use printable ASCII characters"
            )
        trimmed = value.strip()
        if not trimmed:
            continue
        env_key = field_map[field_id]
        _validate_messaging_env_value(platform_id, env_key, trimmed)
        prepared.append((field_id, env_key, trimmed))

    update_process_env = profile == "default"
    with profile_scope(profile, allow_current_alias=False) as scoped_dir:
        from oria_core_constants import get_oria_core_home

        profile_home = Path(get_oria_core_home())
        with profile_mutation_fence(profile_home):
            # The owner check participates in the same path-scoped transaction
            # as the complete .env/config mutation. A second process cannot
            # validate an old snapshot, interleave a write, then receive a
            # truthful-looking acknowledgement for lost state.
            if _multiplex_update_conflict(profile, platform_id, enabled):
                raise MessagingValidationError(
                    "This channel binds a listener owned by Default while multiplex Profiles is enabled"
                )
            prior_runtime = read_profile_runtime_status(scoped_dir)
            for field_id in clear_fields:
                remove_env_value(
                    field_map[field_id], update_process_env=update_process_env
                )
            for _, env_key, value in prepared:
                save_env_value(
                    env_key, value, update_process_env=update_process_env
                )
            if enabled is not None:
                _write_platform_enabled(platform_id, enabled)
            generation = _mark_restart_required(
                profile_home, platform_id, prior_runtime
            )

    _log.info(
        "Messaging platform updated: platform=%s profile=%s enabled=%s "
        "field_ids=%s cleared_field_ids=%s",
        platform_id,
        profile,
        enabled,
        sorted(field_id for field_id, _, _ in prepared),
        sorted(clear_fields),
    )
    return {
        "ok": True,
        "profile": profile,
        "platform": platform_id,
        "generation": generation,
    }


def _restart_messaging_profile(
    *,
    profile: str | None,
    allow_current_alias: bool,
    restart_owner: Callable[[str | None], tuple[object, bool]],
    expected_platform: str | None = None,
    expected_generation: str | None = None,
) -> tuple[object, bool]:
    """Restart one Profile and accept only generations owned by a new action."""

    with profile_scope(profile, allow_current_alias=allow_current_alias) as scoped_dir:
        from oria_core_constants import get_oria_core_home

        profile_home = Path(get_oria_core_home())
        with profile_mutation_fence(profile_home):
            markers = _read_restart_markers(profile_home)
            if expected_platform is not None:
                marker = markers.get(expected_platform)
                if marker is None or marker.get("generation") != expected_generation:
                    raise MessagingValidationError(
                        "Messaging restart generation is no longer current"
                    )

            # Capture the last runtime identity immediately before the restart.
            # This closes the update->restart gap when a gateway starts after
            # the mutation but before the user activates the restart action.
            current_runtime = read_profile_runtime_status(scoped_dir)
            current_fingerprint = _runtime_fingerprint(current_runtime)
            proc, reused = restart_owner(profile)
            if reused:
                # An action launched before the mutation may already have read
                # the old config. It is not proof that these generations were
                # activated, so leave every marker unaccepted for a later retry.
                return proc, True

            # One newly spawned Hermes gateway restart activates every channel
            # mutation that was pending before this exact action. A later
            # mutation receives a new unaccepted generation after this fence.
            for pending_marker in markers.values():
                if current_fingerprint is not None:
                    pending_marker["prior_runtime"] = current_fingerprint
                pending_marker["accepted"] = True
            if markers:
                _write_restart_markers(profile_home, markers)
            return proc, False


def restart_messaging_gateway(
    *,
    profile: str,
    platform_id: str,
    generation: str,
    restart_owner: Callable[[str], tuple[object, bool]] | None = None,
) -> dict[str, object]:
    """Accept one exact restart generation through Hermes' existing owner."""

    if _catalog_lookup(platform_id) is None:
        raise MessagingValidationError("Unknown messaging platform")
    if _RESTART_GENERATION_RE.fullmatch(str(generation or "")) is None:
        raise MessagingValidationError("Messaging restart generation is invalid")

    if restart_owner is None:
        from oria_core_cli.web_server import _spawn_gateway_restart

        restart_owner = lambda target: _spawn_gateway_restart(
            target, exact_profile=True
        )
    _, reused = _restart_messaging_profile(
        profile=profile,
        allow_current_alias=False,
        restart_owner=restart_owner,
        expected_platform=platform_id,
        expected_generation=generation,
    )
    if reused:
        raise MessagingValidationError(
            "A gateway restart is already in progress; retry after it finishes"
        )

    return {
        "ok": True,
        "profile": profile,
        "platform": platform_id,
        "generation": generation,
    }


def test_messaging_platform(
    profile: str,
    platform_id: str,
) -> dict[str, object]:
    """Return a bounded secret-free connection receipt for one platform."""
    result = test_messaging_platform_state(
        platform_id, profile, allow_current_alias=False
    )
    state = result.get("state")
    if not isinstance(state, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", state):
        state = None
    if result.get("ok") is True:
        message = "Channel is connected."
    elif state == "disabled":
        message = "Channel is disabled."
    elif state == "not_configured":
        message = "Channel setup is incomplete."
    elif state in {"gateway_stopped", "startup_failed", "error"}:
        message = "Channel is unavailable. Review gateway status."
    else:
        message = "Channel is waiting for a gateway restart."
    return {
        "ok": result.get("ok") is True,
        "profile": profile,
        "platform": platform_id,
        "state": state,
        "message": message,
    }


def pairing_store(profile: str | None = None, *, allow_current_alias: bool = True):
    from gateway.pairing import PairingStore

    requested = (profile or "").strip()
    if not requested or (allow_current_alias and requested.lower() == "current"):
        return PairingStore()
    from oria_core_cli.profiles import profile_exists, validate_profile_name

    validate_profile_name(requested)
    if not profile_exists(requested):
        raise FileNotFoundError(f"Profile '{requested}' does not exist.")
    return PairingStore(profile=requested)


def list_pairing_state(profile: str | None = None) -> dict[str, object]:
    store = pairing_store(profile)
    return {"pending": store.list_pending(), "approved": store.list_approved()}


def _pairing_platform(value: object) -> str:
    platform = str(value or "")
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,127}", platform):
        raise MessagingValidationError("Pairing platform identity is invalid")
    return platform


def _pairing_user_id(value: object) -> str:
    user_id = str(value or "")
    if (
        not user_id
        or len(user_id) > 256
        or any(ord(character) < 32 for character in user_id)
    ):
        raise MessagingValidationError("Pairing user identity is invalid")
    return user_id


def _pairing_user_name(value: object) -> str | None:
    if value in (None, ""):
        return None
    user_name = str(value)
    if len(user_name) > 160 or any(ord(character) < 32 for character in user_name):
        return None
    return user_name


def _pairing_request_id(value: object, *, required: bool) -> str:
    request_id = str(value or "")
    if not request_id and not required:
        return ""
    if not re.fullmatch(r"[0-9a-f]{16}", request_id):
        raise MessagingValidationError("Pairing request identity is invalid")
    return request_id


def _public_pairing_row(row: object, *, pending: bool) -> dict[str, object]:
    if not isinstance(row, dict):
        raise MessagingValidationError("Pairing row is invalid")
    return {
        "platform": _pairing_platform(row.get("platform")),
        "request_id": _pairing_request_id(row.get("request_id"), required=pending),
        "user_id": _pairing_user_id(row.get("user_id")),
        "user_name": _pairing_user_name(row.get("user_name")),
    }


def list_messaging_pairings(profile: str) -> dict[str, object]:
    store = pairing_store(profile, allow_current_alias=False)
    return {
        "profile": profile,
        "pending": [
            _public_pairing_row(row, pending=True) for row in store.list_pending()
        ],
        "approved": [
            _public_pairing_row(row, pending=False) for row in store.list_approved()
        ],
    }


def approve_messaging_pairing(
    *, profile: str, platform: str, request_id: str, user_id: str
) -> dict[str, object]:
    store = pairing_store(profile, allow_current_alias=False)
    platform = _pairing_platform(platform)
    request_id = _pairing_request_id(request_id, required=True)
    user_id = _pairing_user_id(user_id)
    match = next(
        (
            row
            for row in store.list_pending(platform)
            if row.get("request_id") == request_id and row.get("user_id") == user_id
        ),
        None,
    )
    if match is None:
        raise MessagingValidationError("Pairing request identity no longer matches")
    result = store.approve_request(platform, request_id)
    if not result or result.get("user_id") != user_id:
        raise MessagingValidationError("Pairing request is no longer available")
    return {
        "ok": True,
        "profile": profile,
        "platform": platform,
        "request_id": request_id,
        "user_id": user_id,
    }


def revoke_messaging_pairing(
    *, profile: str, platform: str, user_id: str
) -> dict[str, object]:
    store = pairing_store(profile, allow_current_alias=False)
    platform = _pairing_platform(platform)
    user_id = _pairing_user_id(user_id)
    match = next(
        (row for row in store.list_approved(platform) if row.get("user_id") == user_id),
        None,
    )
    if match is None or not store.revoke(platform, user_id):
        raise MessagingValidationError("Pairing user identity no longer matches")
    return {
        "ok": True,
        "profile": profile,
        "platform": platform,
        "user_id": user_id,
    }


def approve_pairing_request(
    profile: str | None,
    platform: str,
    target: str,
    *,
    request_id_supplied: bool,
) -> dict[str, object]:
    store = pairing_store(profile)
    platform = (platform or "").lower().strip()
    target = (target or "").strip()
    if not platform or not target:
        raise PairingRequestError(400, "platform and request_id or code are required")
    by_request_id = request_id_supplied or store.looks_like_request_id(target)
    result = (
        store.approve_request(platform, target)
        if by_request_id
        else store.approve_code(platform, target.upper())
    )
    if result:
        return {"ok": True, "user": result}
    if not by_request_id and store._is_locked_out(platform):
        raise PairingRequestError(
            429,
            f"Platform '{platform}' is locked out after too many failed approvals.",
        )
    raise PairingRequestError(
        404,
        f"Pairing request or code not found or expired for platform '{platform}'.",
    )


def revoke_pairing_user(
    profile: str | None,
    platform: str,
    user_id: str,
) -> dict[str, bool]:
    store = pairing_store(profile)
    platform = (platform or "").lower().strip()
    if not platform or not user_id:
        raise PairingRequestError(400, "platform and user_id are required")
    if store.revoke(platform, user_id):
        return {"ok": True}
    raise PairingRequestError(
        404,
        f"User {user_id} not found in approved list for {platform}.",
    )


def clear_pending_pairing(profile: str | None = None) -> int:
    return pairing_store(profile).clear_pending()


def _platform_enablement(
    platform_id: str, entry: dict[str, Any], env_on_disk: dict[str, str], scoped: bool,
    source_keys: Collection[str] = (),
) -> tuple[bool, bool, dict | None]:
    """(enabled, configured, home_channel). Profile-scoped: the profile's config.yaml, .env and
    enabled secret sources only, never ``load_gateway_config()`` (see ``builtin_platform_status``)."""
    required = entry["required_env"]
    if scoped:
        # ``source_keys``: names the profile's enabled secret sources resolved (1Password, Bitwarden, a plugin).
        configured = bool(required) and all(env_on_disk.get(key) or key in source_keys for key in required)
        try:
            config = load_config()
            plat_cfg = (config.get("platforms") or {}).get(platform_id)
            plat_cfg = plat_cfg if isinstance(plat_cfg, dict) else {}
            hc = plat_cfg.get("home_channel")
            status = None if required else builtin_platform_status(platform_id, config)
            if status is not None:
                enabled, configured = status  # token-free built-in: nothing to judge but the gateway's verdict
            else:
                if not required:
                    configured = plat_cfg.get("enabled") is True
                # Setup writes credentials without a platforms entry; explicit disable wins.
                raw_enabled = plat_cfg.get("enabled")
                enabled = False if raw_enabled is False else bool(raw_enabled) or configured
            home_channel = hc if isinstance(hc, dict) else None
        except Exception:  # health: allow BLE001 -- one platform's bad config must not blank the page
            _log.debug("Profile-scoped status for %s failed", platform_id, exc_info=True)
            enabled, home_channel = False, None
        return enabled, configured, home_channel
    try:
        from gateway.config import Platform, load_gateway_config

        gateway_config = load_gateway_config()
        platform = Platform(platform_id)
        platform_config = gateway_config.platforms.get(platform)
        enabled = bool(platform_config and platform_config.enabled)
        configured = bool(platform_config and gateway_config._is_platform_connected(platform, platform_config))
        home_channel = platform_config.home_channel.to_dict() if platform_config and platform_config.home_channel else None
    except Exception:
        enabled, home_channel = False, None
        configured = all(env_on_disk.get(key) or os.getenv(key, "") for key in required)
    return enabled, configured, home_channel

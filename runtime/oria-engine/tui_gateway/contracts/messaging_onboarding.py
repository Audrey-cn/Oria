"""Desktop login is distinct from the gateway's sender approval requests."""

from typing import Literal

from .base import Params, Result
from .registry import method


class MessagingOnboardingParams(Params):
    profile: str
    platform: Literal["telegram", "weixin", "whatsapp", "feishu", "dingtalk", "wecom", "qqbot"]
    key: str
    action: Literal["start", "status", "apply", "cancel"]


class MessagingOnboardingResult(Result):
    profile: str
    platform: Literal["telegram", "weixin", "whatsapp", "feishu", "dingtalk", "wecom", "qqbot"]
    key: str
    status: Literal[
        "starting",
        "waiting",
        "scanned",
        "ready",
        "saved",
        "failed",
        "bridge_missing",
        "expired",
        "cancelled",
    ]
    url: str = ""
    identity: str = ""
    remaining_ms: int = 0
    generation: str = ""


method(
    "messaging.onboarding",
    params=MessagingOnboardingParams,
    result=MessagingOnboardingResult,
)

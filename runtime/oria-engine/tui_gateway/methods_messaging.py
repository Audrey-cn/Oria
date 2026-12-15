"""Fixed Profile-scoped messaging JSON-RPC handlers."""

from __future__ import annotations

import re

from .method_ctx import HandlerRegistry

_registry = HandlerRegistry()
method = _registry.method

_PLATFORM_ID_RE = re.compile(r"[a-z0-9][a-z0-9_-]{0,127}")
_FIELD_ID_RE = re.compile(r"[a-z][a-z0-9_]{0,127}")
_REQUEST_ID_RE = re.compile(r"[0-9a-f]{16}")


def _exact_profile(params: dict, method_name: str) -> str:
    if not isinstance(params, dict) or set(params) != {"profile"}:
        raise ValueError(f"{method_name} requires exact parameters: ['profile']")
    profile = params["profile"]
    if not isinstance(profile, str) or not profile or profile.strip() != profile:
        raise ValueError(f"{method_name} requires a canonical Profile")
    from oria_core_cli.profiles import normalize_profile_name, validate_profile_name

    canonical = normalize_profile_name(profile)
    validate_profile_name(canonical)
    if canonical != profile:
        raise ValueError(f"{method_name} requires a canonical Profile")
    return canonical


def _profile_from(params: dict, method_name: str, keys: set[str]) -> str:
    if not isinstance(params, dict) or set(params) != keys:
        raise ValueError(f"{method_name} requires exact parameters")
    return _exact_profile({"profile": params["profile"]}, method_name)


def _platform_id(value: object) -> str:
    if not isinstance(value, str) or _PLATFORM_ID_RE.fullmatch(value) is None:
        raise ValueError("messaging request requires a canonical platform")
    return value


def _user_id(value: object) -> str:
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 256
        or any(ord(character) < 32 for character in value)
    ):
        raise ValueError("messaging request requires a canonical user identity")
    return value


def _update_params(params: dict) -> dict:
    method_name = "messaging.platforms.update"
    profile = _profile_from(
        params,
        method_name,
        {"profile", "platform_id", "enabled", "fields", "clear_fields"},
    )
    platform_id = _platform_id(params["platform_id"])
    enabled = params["enabled"]
    fields = params["fields"]
    clear_fields = params["clear_fields"]
    if enabled is not None and not isinstance(enabled, bool):
        raise ValueError("messaging update requires enabled to be boolean or null")
    if not isinstance(fields, dict) or not isinstance(clear_fields, list):
        raise ValueError("messaging update requires field maps and clear lists")
    if any(
        not isinstance(key, str)
        or _FIELD_ID_RE.fullmatch(key) is None
        or not isinstance(value, str)
        or len(value) > 16_384
        or "\0" in value
        for key, value in fields.items()
    ):
        raise ValueError("messaging update contains an invalid field")
    if any(
        not isinstance(field_id, str) or _FIELD_ID_RE.fullmatch(field_id) is None
        for field_id in clear_fields
    ):
        raise ValueError("messaging update contains an invalid clear field")
    if len(clear_fields) != len(set(clear_fields)):
        raise ValueError("messaging update clear fields must be unique")
    if set(fields) & set(clear_fields):
        raise ValueError("messaging update cannot set and clear the same field")
    return {
        "profile": profile,
        "platform_id": platform_id,
        "enabled": enabled,
        "fields": fields,
        "clear_fields": clear_fields,
    }


@method("messaging.platforms.list")
def _(rid, params: dict, _exact_profile=_exact_profile) -> dict:
    try:
        profile = _exact_profile(params, "messaging.platforms.list")
        from oria_core_cli.messaging_management import list_messaging_platforms

        return _ok(rid, list_messaging_platforms(profile))
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not list messaging platforms")


@method("messaging.onboarding")
def _(rid, params: dict, _profile_from=_profile_from) -> dict:
    from oria_core_cli.config_backend import ConfigBackendUnavailable

    try:
        profile = _profile_from(
            params, "messaging.onboarding", {"profile", "platform", "key", "action"}
        )
        from tui_gateway.messaging_onboarding import onboarding

        return _ok(
            rid, onboarding(profile, params["platform"], params["key"], params["action"])
        )
    except (Exception, ConfigBackendUnavailable):
        return _err(rid, 5016, "Could not complete channel setup")


@method("messaging.platforms.update")
def _(rid, params: dict, _update_params=_update_params) -> dict:
    try:
        parsed = _update_params(params)
        from oria_core_cli.messaging_management import update_messaging_platform

        return _ok(rid, update_messaging_platform(**parsed))
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not update messaging platform")


@method("messaging.platforms.test")
def _(
    rid,
    params: dict,
    _profile_from=_profile_from,
    _platform_id=_platform_id,
) -> dict:
    try:
        profile = _profile_from(
            params,
            "messaging.platforms.test",
            {"profile", "platform_id"},
        )
        platform_id = _platform_id(params["platform_id"])
        from oria_core_cli.messaging_management import test_messaging_platform

        return _ok(rid, test_messaging_platform(profile, platform_id))
    except (KeyError, ValueError) as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not test messaging platform")


@method("messaging.gateway.restart")
def _(
    rid,
    params: dict,
    _profile_from=_profile_from,
    _platform_id=_platform_id,
    _generation_re=_REQUEST_ID_RE,
) -> dict:
    try:
        profile = _profile_from(
            params,
            "messaging.gateway.restart",
            {"profile", "platform_id", "generation"},
        )
        platform_id = _platform_id(params["platform_id"])
        generation = params["generation"]
        if (
            not isinstance(generation, str)
            or _generation_re.fullmatch(generation) is None
        ):
            raise ValueError(
                "messaging restart requires a canonical generation identity"
            )
        from oria_core_cli.messaging_management import restart_messaging_gateway

        return _ok(
            rid,
            restart_messaging_gateway(
                profile=profile,
                platform_id=platform_id,
                generation=generation,
            ),
        )
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not restart messaging gateway")


@method("messaging.pairing.list")
def _(rid, params: dict, _exact_profile=_exact_profile) -> dict:
    try:
        profile = _exact_profile(params, "messaging.pairing.list")
        from oria_core_cli.messaging_management import list_messaging_pairings

        return _ok(rid, list_messaging_pairings(profile))
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not list messaging pairings")


@method("messaging.pairing.approve")
def _(
    rid,
    params: dict,
    _profile_from=_profile_from,
    _platform_id=_platform_id,
    _user_id=_user_id,
    _request_id_re=_REQUEST_ID_RE,
) -> dict:
    try:
        profile = _profile_from(
            params,
            "messaging.pairing.approve",
            {"profile", "platform", "request_id", "user_id"},
        )
        platform = _platform_id(params["platform"])
        request_id = params["request_id"]
        if (
            not isinstance(request_id, str)
            or _request_id_re.fullmatch(request_id) is None
        ):
            raise ValueError(
                "messaging pairing approval requires a canonical request identity"
            )
        user_id = _user_id(params["user_id"])
        from oria_core_cli.messaging_management import approve_messaging_pairing

        return _ok(
            rid,
            approve_messaging_pairing(
                profile=profile,
                platform=platform,
                request_id=request_id,
                user_id=user_id,
            ),
        )
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not approve messaging pairing")


@method("messaging.pairing.revoke")
def _(
    rid,
    params: dict,
    _profile_from=_profile_from,
    _platform_id=_platform_id,
    _user_id=_user_id,
) -> dict:
    try:
        profile = _profile_from(
            params,
            "messaging.pairing.revoke",
            {"profile", "platform", "user_id"},
        )
        platform = _platform_id(params["platform"])
        user_id = _user_id(params["user_id"])
        from oria_core_cli.messaging_management import revoke_messaging_pairing

        return _ok(
            rid,
            revoke_messaging_pairing(
                profile=profile,
                platform=platform,
                user_id=user_id,
            ),
        )
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except FileNotFoundError:
        return _err(rid, 4006, "Profile was not found")
    except Exception:
        return _err(rid, 5016, "Could not revoke messaging pairing")


def register(server) -> None:
    """Bind this module's handlers onto ``server``'s registry."""
    _registry.install(server)

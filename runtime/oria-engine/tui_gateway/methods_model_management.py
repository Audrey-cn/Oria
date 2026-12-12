"""Profile-scoped model inventory and switching JSON-RPC handlers."""

from __future__ import annotations

from dataclasses import asdict, dataclass
import json
import types
from typing import Literal, TypedDict

from .method_ctx import HandlerRegistry

_registry = HandlerRegistry()
method = _registry.method
_profile_scoped = _registry.profile_scoped


class ModelOptionsParams(TypedDict, total=False):
    profile: str | None
    session_id: str
    include_unconfigured: bool
    refresh: bool
    explicit_only: bool


@dataclass(frozen=True)
class ProviderIdentityResolution:
    status: Literal["resolved", "ambiguous", "missing"]
    provider: str | None
    candidates: tuple[str, ...]


def _declared_model_ids(value: object) -> tuple[str, ...]:
    if isinstance(value, str):
        return (value,) if value else ()
    if isinstance(value, dict):
        return tuple(str(model) for model in value if isinstance(model, str) and model)
    if isinstance(value, (list, tuple, set)):
        return tuple(str(model) for model in value if isinstance(model, str) and model)
    return ()


def resolve_legacy_provider_identity(
    *,
    profile: str | None,
    stored_provider: str,
    stored_model: str,
    stored_base_url: str | None,
    configured_catalog: dict[str, object],
) -> ProviderIdentityResolution:
    """Resolve one legacy provider without reading or mutating runtime state."""
    from oria_core_cli.route_identity import normalize_route_base_url

    catalog_profile = configured_catalog.get("profile", profile)
    if catalog_profile != profile:
        return ProviderIdentityResolution("missing", None, ())
    wrapped = configured_catalog.get("providers")
    providers = wrapped if isinstance(wrapped, dict) else configured_catalog

    normalized_stored_base_url = normalize_route_base_url(stored_base_url)
    candidates: list[str] = []
    for raw_provider, raw_entry in providers.items():
        if not isinstance(raw_provider, str) or not raw_provider or not isinstance(raw_entry, dict):
            continue
        if stored_base_url:
            endpoint = raw_entry.get("base_url", raw_entry.get("api"))
            if (
                isinstance(endpoint, str)
                and normalize_route_base_url(endpoint) == normalized_stored_base_url
            ):
                candidates.append(raw_provider)
            continue
        declared = set(_declared_model_ids(raw_entry.get("models")))
        declared.update(_declared_model_ids(raw_entry.get("model")))
        declared.update(_declared_model_ids(raw_entry.get("default_model")))
        if stored_model in declared:
            candidates.append(raw_provider)

    ordered = tuple(sorted(set(candidates)))
    if len(ordered) == 1:
        return ProviderIdentityResolution("resolved", ordered[0], ordered)
    if ordered:
        return ProviderIdentityResolution("ambiguous", None, ordered)
    return ProviderIdentityResolution("missing", None, ())


def _configured_provider_catalog(profile: str | None) -> dict[str, object]:
    """Build a no-network catalog from the exact active Profile config."""
    from oria_core_cli.inventory import load_picker_context
    from oria_core_cli.providers import custom_provider_slug

    context = load_picker_context()
    providers: dict[str, dict[str, object]] = {}
    for entry in context.custom_providers or []:
        if not isinstance(entry, dict):
            continue
        provider_key = str(entry.get("provider_key") or "").strip()
        display_name = str(entry.get("name") or "").strip()
        provider = provider_key or custom_provider_slug(display_name)
        if not provider or provider in providers:
            continue
        providers[provider] = {
            "base_url": entry.get("base_url"),
            "models": entry.get("models"),
            "model": entry.get("model"),
            "default_model": entry.get("default_model"),
        }
    return {"profile": profile, "providers": providers}


def _legacy_session_identity(
    row: dict[str, object], configured_catalog: dict[str, object]
) -> tuple[str, str, str | None] | None:
    raw_config = row.get("model_config")
    try:
        config = json.loads(raw_config) if isinstance(raw_config, str) else raw_config
    except (TypeError, json.JSONDecodeError):
        return None
    if not isinstance(config, dict):
        return None
    stored_provider = config.get("provider")
    stored_model = config.get("model") or row.get("model")
    stored_base_url = config.get("base_url")
    if not isinstance(stored_provider, str) or not stored_provider:
        return None
    if not isinstance(stored_model, str) or not stored_model:
        return None
    if stored_base_url is not None and not isinstance(stored_base_url, str):
        return None

    providers = configured_catalog.get("providers")
    if isinstance(providers, dict) and stored_provider in providers:
        return None
    try:
        from oria_core_cli.auth import is_runtime_provider_routable

        if is_runtime_provider_routable(stored_provider):
            return None
    except Exception:
        pass
    return stored_provider, stored_model, stored_base_url


def _apply_legacy_provider_identity(
    db: object,
    *,
    profile: str | None,
    session_id: str,
    stored_provider: str,
    stored_model: str,
    stored_base_url: str | None,
    provider: str,
    allow_ambiguous: bool,
) -> bool:
    """CAS one provider through SessionDB's fenced write owner."""

    def _apply(conn) -> bool:
        current_resolution = resolve_legacy_provider_identity(
            profile=profile,
            stored_provider=stored_provider,
            stored_model=stored_model,
            stored_base_url=stored_base_url,
            configured_catalog=_configured_provider_catalog(profile),
        )
        if allow_ambiguous:
            if (
                current_resolution.status != "ambiguous"
                or provider not in current_resolution.candidates
            ):
                return False
        elif (
            current_resolution.status != "resolved"
            or current_resolution.provider != provider
        ):
            return False

        row = conn.execute(
            "SELECT model, model_config FROM sessions WHERE id = ?", (session_id,)
        ).fetchone()
        if row is None or row["model"] != stored_model:
            return False
        raw_config = row["model_config"]
        try:
            config = json.loads(raw_config) if isinstance(raw_config, str) else raw_config
        except (TypeError, json.JSONDecodeError):
            return False
        if not isinstance(config, dict):
            return False
        if config.get("provider") != stored_provider:
            return False
        if config.get("model", stored_model) != stored_model:
            return False
        repaired = dict(config)
        repaired["provider"] = provider
        encoded = json.dumps(repaired)
        updated = conn.execute(
            "UPDATE sessions SET model_config = ? "
            "WHERE id = ? AND model IS ? AND model_config IS ?",
            (encoded, session_id, stored_model, raw_config),
        )
        return updated.rowcount == 1

    try:
        return bool(
            db._execute_provider_reference_write(
                _apply,
                {"provider": provider, "model": stored_model},
            )
        )
    except ValueError:
        return False


def _session_provider_identity_projection(
    *,
    profile: str | None,
    row: dict[str, object],
    db: object,
    configured_catalog: dict[str, object],
) -> dict[str, object] | None:
    identity = _legacy_session_identity(row, configured_catalog)
    if identity is None:
        return None
    stored_provider, stored_model, stored_base_url = identity
    resolution = resolve_legacy_provider_identity(
        profile=profile,
        stored_provider=stored_provider,
        stored_model=stored_model,
        stored_base_url=stored_base_url,
        configured_catalog=configured_catalog,
    )
    if resolution.status == "resolved" and resolution.provider is not None:
        if _apply_legacy_provider_identity(
            db,
            profile=profile,
            session_id=str(row.get("id") or ""),
            stored_provider=stored_provider,
            stored_model=stored_model,
            stored_base_url=stored_base_url,
            provider=resolution.provider,
            allow_ambiguous=False,
        ):
            return None
        status = "provider_identity_stale"
    else:
        status = f"provider_identity_{resolution.status}"
    return {
        "status": status,
        "stored_provider": stored_provider,
        "model": stored_model,
        "candidates": list(resolution.candidates),
    }


def _model_management_requested_profile(rid: object, params: dict[str, object]) -> tuple[str | None, dict | None]:
    value = params.get("profile")
    if value is not None and not isinstance(value, str):
        return None, _err(rid, 4006, "profile must be a Profile name or null")
    profile = value.strip() if isinstance(value, str) else ""
    if not profile:
        return None, None
    try:
        from oria_core_cli.profiles import normalize_profile_name, profile_exists

        available = profile_exists(profile)
        is_launch_profile = normalize_profile_name(profile) == _current_profile_name()
    except Exception:
        available = False
        is_launch_profile = False
    if not available or (_profile_home(profile) is None and not is_launch_profile):
        return None, _err(rid, 4006, "target Profile is unavailable")
    return profile, None


def _model_management_profile_session(
    rid: object,
    params: dict[str, object],
    profile: str | None,
    *,
    required: bool,
) -> tuple[tuple[str, dict] | None, dict | None]:
    value = params.get("session_id")
    if value is None or value == "":
        if required:
            return None, _err(rid, 4002, "session_id required for this model scope")
        return None, None
    if not isinstance(value, str):
        return None, _err(rid, 4006, "session_id must be a Gateway session ID")
    session = _sessions.get(value)
    if session is None:
        return None, _err(rid, 4001, "session not found")
    expected_home = _profile_home_identity(_profile_home(profile))
    if _profile_home_identity(session.get("profile_home")) != expected_home:
        return None, _err(rid, 4006, "session does not belong to the requested Profile")
    return (value, session), None


def _model_management_canonical_selection(
    rid: object,
    params: dict[str, object],
    agent: object | None,
) -> tuple[tuple[str, str] | None, dict | None]:
    provider = params.get("provider")
    model = params.get("model")
    if not isinstance(provider, str) or not provider:
        return None, _err(rid, 4002, "provider required")
    if not isinstance(model, str) or not model:
        return None, _err(rid, 4002, "model required")
    try:
        from oria_core_cli.inventory import build_model_options_payload
        from oria_core_cli.newcc_model_library import model_library_scope

        with model_library_scope():
            payload = build_model_options_payload(
                _model_picker_context(agent),
                include_unconfigured=True,
            )
    except Exception as exc:
        return None, _err(rid, 5033, str(exc))
    for row in payload.get("providers", []):
        if row.get("slug") == provider and model in row.get("models", []):
            return (provider, model), None
    return None, _err(rid, 4002, "provider/model is not in the current Profile inventory")


@method("model.options")
@_profile_scoped
def model_options(rid: object, params: ModelOptionsParams) -> dict[str, object]:
    skew = _model_skew_err(rid)
    if skew is not None:
        return skew
    if "profile" not in params:
        return _model_native_options(rid, params)
    profile, profile_error = _model_management_requested_profile(rid, params)
    if profile_error:
        return profile_error
    try:
        target, session_error = _model_management_profile_session(
            rid, params, profile, required=False
        )
        if session_error:
            return session_error
        agent = target[1].get("agent") if target else None
        from oria_core_cli.inventory import build_model_options_payload

        payload = build_model_options_payload(
            _model_picker_context(agent),
            explicit_only=params.get("explicit_only", False),
            include_unconfigured=params.get("include_unconfigured", False),
            refresh=params.get("refresh", False),
        )
        if target:
            from oria_core_constants import resolve_reasoning_config
            from oria_core_cli.config import load_config

            reasoning = getattr(agent, "reasoning_config", None) or target[1].get("create_reasoning_override")
            if reasoning is None:
                reasoning = resolve_reasoning_config(load_config(), payload.get("model") or "")
            if reasoning:
                payload["session_reasoning_effort"] = (
                    "none" if reasoning.get("enabled") is False else reasoning.get("effort")
                )
        return _ok(rid, {**payload, "profile": profile})
    except Exception as exc:
        return _err(rid, 5033, str(exc))


@method("model.advanced")
@_profile_scoped
def model_advanced(rid: object, params: dict[str, object]) -> dict[str, object]:
    profile, profile_error = _model_management_requested_profile(rid, params)
    if profile_error:
        return profile_error
    try:
        from oria_core_cli.config import load_config
        from oria_core_cli.moa_config import normalize_moa_config

        cfg = load_config()
        auxiliary_cfg = cfg.get("auxiliary", {}) if isinstance(cfg, dict) else {}
        if not isinstance(auxiliary_cfg, dict):
            auxiliary_cfg = {}

        tasks: list[dict[str, object]] = []
        for slot in (
            "vision",
            "web_extract",
            "compression",
            "skills_hub",
            "approval",
            "mcp",
            "title_generation",
            "triage_specifier",
            "kanban_decomposer",
            "profile_describer",
            "curator",
        ):
            slot_cfg = auxiliary_cfg.get(slot, {})
            if not isinstance(slot_cfg, dict):
                slot_cfg = {}
            tasks.append(
                {
                    "task": slot,
                    "provider": str(slot_cfg.get("provider", "auto") or "auto"),
                    "model": str(slot_cfg.get("model", "") or ""),
                    "base_url": str(slot_cfg.get("base_url", "") or ""),
                }
            )

        model_cfg = cfg.get("model", {}) if isinstance(cfg, dict) else {}
        if isinstance(model_cfg, dict):
            main = {
                "provider": str(model_cfg.get("provider", "") or ""),
                "model": str(model_cfg.get("default", model_cfg.get("name", "")) or ""),
            }
        else:
            main = {"provider": "", "model": str(model_cfg) if model_cfg else ""}

        moa = normalize_moa_config(cfg.get("moa") if isinstance(cfg, dict) else {})
        return _ok(
            rid,
            {
                "profile": profile,
                "auxiliary": {"main": main, "tasks": tasks},
                "moa": moa,
            },
        )
    except Exception as exc:
        return _err(rid, 5033, str(exc))


@method("model.set")
@_profile_scoped
def model_set(rid: object, params: dict[str, object]) -> dict[str, object]:
    allowed = {
        "profile",
        "session_id",
        "scope",
        "provider",
        "model",
        "confirm_expensive_model",
    }
    extra = set(params) - allowed
    if extra:
        return _err(rid, 4006, f"unsupported model.set field: {sorted(extra)[0]}")
    profile, profile_error = _model_management_requested_profile(rid, params)
    if profile_error:
        return profile_error
    scope = params.get("scope")
    if scope not in {"profile", "session", "once"}:
        return _err(rid, 4002, "scope must be profile, session, or once")
    if scope == "profile" and params.get("session_id") not in {None, ""}:
        return _err(rid, 4006, "profile model scope does not accept session_id")
    target, session_error = _model_management_profile_session(
        rid, params, profile, required=scope in {"session", "once"}
    )
    if session_error:
        return session_error
    agent = target[1].get("agent") if target else None
    selection, selection_error = _model_management_canonical_selection(rid, params, agent)
    if selection_error:
        return selection_error
    provider, model = selection
    raw = f"{model} --provider {provider}"
    if scope == "once":
        raw += " --once"
    confirm = bool(params.get("confirm_expensive_model", False))
    try:
        if target:
            sid, session = target
            if session.get("running"):
                if not confirm:
                    result = _apply_model_switch(
                        sid,
                        session,
                        raw,
                        confirm_expensive_model=False,
                        persist_override=False,
                        preview_only=True,
                    )
                    if result.get("confirm_required"):
                        result["deferred"] = False
                        return _ok(
                            rid,
                            {
                                "provider": provider,
                                "model": model,
                                "scope": scope,
                                "deferred": False,
                                "confirmation_required": True,
                                "message": str(
                                    result.get("confirm_message")
                                    or result.get("warning")
                                    or ""
                                ),
                            },
                        )
                _queue_model_switch(
                    session,
                    raw=raw,
                    confirm_expensive_model=confirm,
                    display_model=model,
                    display_provider=provider,
                )
                result = {"deferred": True, "confirm_required": False, "warning": ""}
            else:
                result = _apply_model_switch(
                    sid,
                    session,
                    raw,
                    confirm_expensive_model=confirm,
                    persist_override=False,
                )
                result.setdefault("deferred", False)
        else:
            result = _apply_model_switch(
                "",
                {"agent": None},
                raw,
                confirm_expensive_model=confirm,
                persist_override=True,
                pin_session_override=False,
            )
            result["deferred"] = False
    except Exception as exc:
        return _err(rid, 5001, str(exc))
    confirmation_required = bool(result.get("confirm_required", False))
    message = str(
        result.get("confirm_message")
        or result.get("warning")
        or ""
    )
    return _ok(
        rid,
        {
            "provider": provider,
            "model": model,
            "scope": scope,
            "deferred": bool(result.get("deferred", False)),
            "confirmation_required": confirmation_required,
            "message": message,
        },
    )


@method("model.session.repair")
@_profile_scoped
def model_session_repair(
    rid: object, params: dict[str, object]
) -> dict[str, object]:
    if set(params) - {"profile", "session_id", "provider"}:
        return _err(rid, 4006, "provider_identity_invalid_request")
    if "profile" not in params:
        return _err(rid, 4006, "profile must be explicit")
    profile, profile_error = _model_management_requested_profile(rid, params)
    if profile_error:
        return profile_error
    session_id = params.get("session_id")
    provider = params.get("provider")
    if not isinstance(session_id, str) or not session_id.strip():
        return _err(rid, 4006, "session_id required")
    if not isinstance(provider, str) or not provider.strip():
        return _err(rid, 4006, "provider_identity_invalid_choice")
    session_id = session_id.strip()
    provider = provider.strip()

    with _profile_db(params) as db:
        if db is None:
            return _db_unavailable_error(rid, code=5036)
        try:
            row = db.get_session(session_id)
            if not isinstance(row, dict):
                return _err(rid, 4007, "provider_identity_stale")
            configured_catalog = _configured_provider_catalog(profile)
            identity = _legacy_session_identity(row, configured_catalog)
            if identity is None:
                return _err(rid, 4092, "provider_identity_stale")
            stored_provider, stored_model, stored_base_url = identity
            resolution = resolve_legacy_provider_identity(
                profile=profile,
                stored_provider=stored_provider,
                stored_model=stored_model,
                stored_base_url=stored_base_url,
                configured_catalog=configured_catalog,
            )
            if resolution.status != "ambiguous" or provider not in resolution.candidates:
                return _err(rid, 4006, "provider_identity_invalid_choice")
            if not _apply_legacy_provider_identity(
                db,
                profile=profile,
                session_id=session_id,
                stored_provider=stored_provider,
                stored_model=stored_model,
                stored_base_url=stored_base_url,
                provider=provider,
                allow_ambiguous=True,
            ):
                return _err(rid, 4092, "provider_identity_stale")
            return _ok(
                rid,
                {
                    "status": "repaired",
                    "profile": profile,
                    "session_id": session_id,
                    "provider": provider,
                    "model": stored_model,
                },
            )
        except Exception:
            return _err(rid, 5036, "provider_identity_repair_failed")


def _provider_param(rid: object, params: dict[str, object]) -> tuple[str | None, dict | None]:
    value = params.get("provider", params.get("slug"))
    if not isinstance(value, str) or not value.strip():
        return None, _err(rid, 4001, "provider is required")
    return value.strip(), None


def _model_management_profile_home(profile: str | None):
    from oria_core_constants import get_oria_core_home

    return _profile_home(profile) or get_oria_core_home()


def _explicit_custom_profile(
    rid: object, params: dict[str, object]
) -> tuple[str | None, dict | None]:
    if "profile" not in params:
        return None, _err(rid, 4006, "profile must be explicit")
    return _model_management_requested_profile(rid, params)


def _custom_provider_input(
    rid: object,
    params: dict[str, object],
    *,
    allow_existing: bool,
) -> tuple[tuple[str | None, dict[str, object]] | None, dict | None]:
    input_fields = {
        "name", "base_url", "api_mode", "default_model", "models", "discovery"
    }
    allowed = {"profile", *input_fields}
    if allow_existing:
        allowed.add("provider")
    extra = set(params) - allowed
    if extra:
        return None, _err(
            rid, 4006, f"unsupported custom provider field: {sorted(extra)[0]}"
        )
    existing = params.get("provider")
    if existing is not None and (
        not isinstance(existing, str) or not existing.strip()
    ):
        return None, _err(rid, 4006, "provider must be a canonical Hermes slug")
    provider_input = {field: params.get(field) for field in input_fields}
    return ((existing.strip() if isinstance(existing, str) else None), provider_input), None


@method("model.custom.test")
@_profile_scoped
def model_custom_test(rid: object, params: dict[str, object]) -> dict[str, object]:
    profile, error = _explicit_custom_profile(rid, params)
    if error:
        return error
    parsed, error = _custom_provider_input(rid, params, allow_existing=False)
    if error:
        return error
    try:
        from oria_core_cli.model_management_api import test_custom_provider

        return _ok(rid, test_custom_provider(provider=parsed[1]))
    except ValueError:
        return _err(rid, 4006, "custom provider request is invalid")
    except Exception:
        return _err(rid, 5037, "custom provider test failed")


@method("model.provider.test")
@_profile_scoped
def model_provider_test(rid: object, params: dict[str, object]) -> dict[str, object]:
    if set(params) != {"profile", "provider"}:
        return _err(rid, 4006, "model provider test request is invalid")
    profile, error = _explicit_custom_profile(rid, params)
    if error:
        return error
    provider, error = _provider_param(rid, params)
    if error:
        return error
    try:
        from oria_core_cli.model_management_api import test_provider_connection

        return _ok(
            rid,
            test_provider_connection(
                profile_home=_model_management_profile_home(profile),
                provider=provider,
            ),
        )
    except LookupError:
        return _err(rid, 4005, "model provider not found")
    except ValueError:
        return _err(rid, 4006, "model provider test request is invalid")
    except Exception:
        return _err(rid, 5037, "model provider test failed")


@method("model.custom.upsert")
@_profile_scoped
def model_custom_upsert(rid: object, params: dict[str, object]) -> dict[str, object]:
    profile, error = _explicit_custom_profile(rid, params)
    if error:
        return error
    parsed, error = _custom_provider_input(rid, params, allow_existing=True)
    if error:
        return error
    existing, provider_input = parsed
    try:
        from oria_core_cli.model_management_api import upsert_custom_provider

        row = upsert_custom_provider(
            profile_home=_model_management_profile_home(profile),
            provider=provider_input,
            existing_provider=existing,
        )
        return _ok(rid, {"provider": row})
    except LookupError:
        return _err(rid, 4005, "custom provider not found")
    except ValueError:
        return _err(rid, 4006, "custom provider request is invalid")
    except Exception:
        return _err(rid, 5038, "custom provider could not be saved")


@method("model.custom.preflight_delete")
@_profile_scoped
def model_custom_preflight_delete(
    rid: object, params: dict[str, object]
) -> dict[str, object]:
    if set(params) - {"profile", "provider"}:
        return _err(rid, 4006, "custom provider delete request is invalid")
    profile, error = _explicit_custom_profile(rid, params)
    if error:
        return error
    provider, error = _provider_param(rid, params)
    if error:
        return error
    try:
        from oria_core_cli.model_management_api import preflight_delete_custom_provider

        return _ok(
            rid,
            preflight_delete_custom_provider(
                profile_home=_model_management_profile_home(profile), provider=provider
            ),
        )
    except LookupError:
        return _err(rid, 4005, "custom provider not found")
    except Exception:
        return _err(rid, 5039, "custom provider delete preflight failed")


@method("model.custom.delete")
@_profile_scoped
def model_custom_delete(rid: object, params: dict[str, object]) -> dict[str, object]:
    if set(params) - {"profile", "provider", "revision", "confirm"}:
        return _err(rid, 4006, "custom provider delete request is invalid")
    profile, error = _explicit_custom_profile(rid, params)
    if error:
        return error
    provider, error = _provider_param(rid, params)
    if error:
        return error
    revision = params.get("revision")
    if not isinstance(revision, str) or not revision:
        return _err(rid, 4006, "delete preflight revision is required")
    try:
        from oria_core_cli.model_management_api import delete_custom_provider

        return _ok(
            rid,
            delete_custom_provider(
                profile_home=_model_management_profile_home(profile),
                provider=provider,
                revision=revision,
                confirm=params.get("confirm") is True,
            ),
        )
    except RuntimeError as exc:
        if str(exc) == "stale_preflight":
            return _err(rid, 4091, "custom provider delete preflight is stale")
        return _err(rid, 5040, "custom provider could not be deleted")
    except PermissionError:
        return _err(rid, 4006, "custom provider delete confirmation is required")
    except LookupError:
        return _err(rid, 4005, "custom provider not found")
    except Exception:
        return _err(rid, 5040, "custom provider could not be deleted")


def _copy_profile_home(
    rid: object, params: dict[str, object], field: str
) -> tuple[object | None, dict | None]:
    if field not in params:
        return None, _err(rid, 4006, f"{field} must be explicit")
    value = params.get(field)
    if value is not None and not isinstance(value, str):
        return None, _err(rid, 4006, f"{field} must be a Profile name or null")
    profile = value.strip() if isinstance(value, str) else None
    if isinstance(value, str) and not profile:
        return None, _err(rid, 4006, f"{field} must be a Profile name or null")
    if profile is not None:
        checked, error = _model_management_requested_profile(
            rid, {"profile": profile}
        )
        if error:
            return None, error
        profile = checked
    return _model_management_profile_home(profile), None


def _copy_profile_args(
    rid: object, params: dict[str, object]
) -> tuple[tuple[object, object, list[str]] | None, dict | None]:
    if set(params) - {"source_profile", "target_profile", "providers"}:
        return None, _err(rid, 4006, "Profile copy request is invalid")
    source_home, error = _copy_profile_home(rid, params, "source_profile")
    if error:
        return None, error
    target_home, error = _copy_profile_home(rid, params, "target_profile")
    if error:
        return None, error
    if _profile_home_identity(source_home) == _profile_home_identity(target_home):
        return None, _err(rid, 4006, "source and target Profiles must differ")
    providers = params.get("providers")
    if not isinstance(providers, list) or any(
        not isinstance(item, str) or not item.strip() for item in providers
    ):
        return None, _err(rid, 4006, "providers must be an explicit slug list")
    normalized = [item.strip() for item in providers]
    if len(set(normalized)) != len(normalized):
        return None, _err(rid, 4006, "providers must not contain duplicates")
    return (source_home, target_home, normalized), None


@method("model.profile.copy_preflight")
def model_profile_copy_preflight(
    rid: object, params: dict[str, object]
) -> dict[str, object]:
    values, error = _copy_profile_args(rid, params)
    if error:
        return error
    try:
        from oria_core_cli.model_management_api import preflight_copy_profile_providers

        source_home, target_home, providers = values
        return _ok(
            rid,
            preflight_copy_profile_providers(
                source_home=source_home,
                target_home=target_home,
                providers=providers,
            ),
        )
    except Exception:
        return _err(rid, 5041, "Profile copy preflight failed")


@method("model.profile.copy")
def model_profile_copy(rid: object, params: dict[str, object]) -> dict[str, object]:
    values, error = _copy_profile_args(rid, params)
    if error:
        return error
    try:
        from oria_core_cli.model_management_api import copy_profile_providers

        source_home, target_home, providers = values
        return _ok(
            rid,
            copy_profile_providers(
                source_home=source_home,
                target_home=target_home,
                providers=providers,
            ),
        )
    except Exception:
        return _err(rid, 5042, "Profile copy failed")


@method("model.save_key")
@_profile_scoped
def model_save_key(rid: object, params: dict[str, object]) -> dict[str, object]:
    skew = _model_skew_err(rid)
    if skew is not None:
        return skew
    if "provider" not in params:
        return _model_native_save_key(rid, params)
    profile, error = _model_management_requested_profile(rid, params)
    if error:
        return error
    provider, error = _provider_param(rid, params)
    api_key = params.get("api_key")
    if error:
        return error
    if not isinstance(api_key, str) or not api_key.strip():
        return _err(rid, 4001, "api_key is required")
    try:
        from oria_core_cli.model_management_api import save_provider_key

        session = _sessions.get(params.get("session_id", ""))
        agent = session.get("agent") if session else None
        row = save_provider_key(
            profile_home=_model_management_profile_home(profile),
            provider=provider,
            api_key=api_key,
            **({"vault_backed": True} if params.get("vault_backed") is True else {}),
            picker_context=_model_picker_context(agent),
        )
        return _ok(rid, {"provider": row})
    except PermissionError:
        return _err(rid, 4006, "managed credentials are read-only")
    except ValueError:
        return _err(rid, 4006, "provider credential request is invalid")
    except Exception:
        return _err(rid, 5034, "provider credential could not be saved")


@method("vault.invalidate_profile")
@_profile_scoped
def vault_invalidate_profile(rid, params):
    from agent.desktop_vault import fetch_profile_secrets, invalidate_profile_secrets, vault_profile_for_home
    from agent.secret_scope import refresh_installed_secret_scope
    from oria_core_cli.config import invalidate_env_cache
    profile, error = _model_management_requested_profile(rid, params)
    if error:
        return error
    home = _model_management_profile_home(profile)
    name = vault_profile_for_home(home)
    if name is not None:
        invalidate_profile_secrets(name)
        fetch_profile_secrets(name)  # refresh scopes held by other turns, including sessionless calls
        invalidate_env_cache()
        refresh_installed_secret_scope(home)
    return _ok(rid, {"ok": True})


@method("model.disconnect")
@_profile_scoped
def model_disconnect(rid: object, params: dict[str, object]) -> dict[str, object]:
    profile, error = _model_management_requested_profile(rid, params)
    if error:
        return error
    provider, error = _provider_param(rid, params)
    if error:
        return error
    try:
        from oria_core_cli.model_management_api import disconnect_provider
        if provider == "copilot":
            from oria_core_cli.auth import suppress_credential_source
            for env_var in ("COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"):
                suppress_credential_source(provider, "env:" + env_var)

        return _ok(
            rid,
            disconnect_provider(
                **({"vault_backed": True} if params.get("vault_backed") is True else {}),
                profile_home=_model_management_profile_home(profile),
                provider=provider,
            ),
        )
    except LookupError:
        return _err(rid, 4005, "no credentials found for provider")
    except Exception:
        return _err(rid, 5035, "provider credentials could not be disconnected")


def _auth_args(
    rid: object, params: dict[str, object]
) -> tuple[tuple[str | None, str, str | None] | None, dict | None]:
    profile, error = _model_management_requested_profile(rid, params)
    if error:
        return None, error
    provider, error = _provider_param(rid, params)
    if error:
        return None, error
    attempt_id = params.get("attempt_id")
    if attempt_id is not None and (not isinstance(attempt_id, str) or not attempt_id):
        return None, _err(rid, 4001, "attempt_id is required")
    return (profile, provider, attempt_id), None


@method("model.auth.start")
@_profile_scoped
def model_auth_start(rid: object, params: dict[str, object]) -> dict[str, object]:
    values, error = _auth_args(rid, params)
    if error:
        return error
    profile, provider, _ = values
    try:
        from oria_core_cli.model_management_api import start_provider_auth

        return _ok(
            rid,
            asdict(
                start_provider_auth(
                    profile_home=_model_management_profile_home(profile),
                    provider=provider,
                )
            ),
        )
    except Exception:
        return _err(rid, 5036, "provider authentication could not be started")


def _auth_status_call(rid: object, params: dict[str, object], operation: str) -> dict[str, object]:
    values, error = _auth_args(rid, params)
    if error:
        return error
    profile, provider, attempt_id = values
    if attempt_id is None:
        return _err(rid, 4001, "attempt_id is required")
    try:
        from oria_core_cli import model_management_api as api

        kwargs = {
            "profile_home": _model_management_profile_home(profile),
            "provider": provider,
            "attempt_id": attempt_id,
        }
        if operation == "status":
            result = api.get_provider_auth_status(**kwargs)
        elif operation == "cancel":
            result = api.cancel_provider_auth(**kwargs)
        else:
            code = params.get("authorization_code")
            if not isinstance(code, str) or not code.strip():
                return _err(rid, 4001, "authorization_code is required")
            result = api.complete_provider_auth(**kwargs, authorization_code=code)
        return _ok(rid, asdict(result))
    except Exception:
        return _err(rid, 5036, "provider authentication operation failed")


@method("model.auth.status")
@_profile_scoped
def model_auth_status(rid: object, params: dict[str, object]) -> dict[str, object]:
    return _auth_status_call(rid, params, "status")


@method("model.auth.complete")
@_profile_scoped
def model_auth_complete(rid: object, params: dict[str, object]) -> dict[str, object]:
    return _auth_status_call(rid, params, "complete")


@method("model.auth.cancel")
@_profile_scoped
def model_auth_cancel(rid: object, params: dict[str, object]) -> dict[str, object]:
    return _auth_status_call(rid, params, "cancel")


def register(server) -> None:
    globals_ = vars(server)
    globals_["_model_native_options"] = server._methods["model.options"]
    globals_["_model_native_save_key"] = server._methods["model.save_key"]
    globals_["ProviderIdentityResolution"] = ProviderIdentityResolution
    for helper in (
        _declared_model_ids,
        resolve_legacy_provider_identity,
        _model_management_requested_profile,
        _model_management_profile_session,
        _model_management_canonical_selection,
        _configured_provider_catalog,
        _legacy_session_identity,
        _apply_legacy_provider_identity,
        _session_provider_identity_projection,
        _provider_param,
        _model_management_profile_home,
        _explicit_custom_profile,
        _custom_provider_input,
        _copy_profile_home,
        _copy_profile_args,
        _auth_args,
        _auth_status_call,
    ):
        globals_[helper.__name__] = types.FunctionType(
            helper.__code__, globals_, helper.__name__, helper.__defaults__, helper.__closure__
        )
    _registry.install(server)

    # Explicit NewCC profile requests retain their public missing-profile code;
    # native requests keep the upstream profile-authority contract.
    scoped_options = server._methods["model.options"]

    def options_with_profile_error_contract(rid, params):
        response = scoped_options(rid, params)
        error = response.get("error") if isinstance(response, dict) else None
        if "profile" in params and isinstance(error, dict) and error.get("code") == 4064:
            response = {**response, "error": {**error, "code": 4006}}
        return response

    server.register_method("model.options", options_with_profile_error_contract)

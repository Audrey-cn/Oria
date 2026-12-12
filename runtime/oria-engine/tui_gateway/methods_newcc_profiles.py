"""Hermes Profile catalog and lifecycle JSON-RPC handlers."""

from .method_ctx import HandlerRegistry

_registry = HandlerRegistry()
method = _registry.method


def _exact(params: dict, keys: set[str], method_name: str) -> dict:
    if not isinstance(params, dict) or set(params) != keys:
        raise ValueError(f"{method_name} requires exact parameters: {sorted(keys)}")
    return params


def _profile_payload(profile) -> dict:
    return {
        "name": profile.name,
        "path": str(profile.path),
        "is_default": profile.is_default,
        "gateway_running": profile.gateway_running,
        "model": profile.model,
        "provider": profile.provider,
        "skill_count": profile.skill_count,
        "description": profile.description,
        "description_auto": profile.description_auto,
    }


def _profile_by_name(name: str):
    from oria_core_cli.profiles import list_profiles, normalize_profile_name

    canonical = normalize_profile_name(name)
    for profile in list_profiles():
        if profile.name == canonical:
            return profile
    raise FileNotFoundError(f"Profile '{canonical}' does not exist.")


def _profile_dir(name: str):
    from oria_core_cli.profiles import get_profile_dir, normalize_profile_name, profile_exists

    canonical = normalize_profile_name(name)
    if not profile_exists(canonical):
        raise FileNotFoundError(f"Profile '{canonical}' does not exist.")
    return canonical, get_profile_dir(canonical)


@method("newcc.profiles.catalog")
def _(rid, params: dict, _exact=_exact, _profile_payload=_profile_payload) -> dict:
    try:
        _exact(params, set(), "newcc.profiles.catalog")
        from oria_core_cli.profiles import list_profiles

        return _ok(rid, {"profiles": [_profile_payload(profile) for profile in list_profiles()]})
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.rename")
def _(
    rid,
    params: dict,
    _exact=_exact,
    _profile_payload=_profile_payload,
    _profile_by_name=_profile_by_name,
) -> dict:
    try:
        p = _exact(params, {"profile", "new_name"}, "newcc.profiles.rename")
        from oria_core_cli.profiles import rename_profile

        # Snapshot the complete public row before the side effect. Every
        # catalog field survives a rename except the canonical name/path and
        # gateway state (rename_profile stops the old gateway). A catalog read
        # after the directory move could otherwise turn a committed rename
        # into a false RPC failure.
        source = _profile_by_name(str(p["profile"]))
        if source.is_default:
            raise ValueError("The default Profile cannot be renamed.")
        committed = _profile_payload(source)
        path = rename_profile(str(p["profile"]), str(p["new_name"]))
        committed.update(
            name=path.name,
            path=str(path),
            is_default=False,
            gateway_running=False,
        )
        return _ok(rid, {"profile": committed})
    except (ValueError, FileNotFoundError, FileExistsError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.delete")
def _(rid, params: dict, _exact=_exact) -> dict:
    try:
        p = _exact(params, {"profile"}, "newcc.profiles.delete")
        from oria_core_cli.profiles import delete_profile, normalize_profile_name

        name = normalize_profile_name(str(p["profile"]))
        path = delete_profile(name, yes=True)
        return _ok(rid, {"name": name, "path": str(path)})
    except (ValueError, FileNotFoundError, FileExistsError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.soul.get")
def _(rid, params: dict, _exact=_exact, _profile_dir=_profile_dir) -> dict:
    try:
        p = _exact(params, {"profile"}, "newcc.profiles.soul.get")
        name, profile_dir = _profile_dir(str(p["profile"]))
        soul = profile_dir / "SOUL.md"
        exists = soul.is_file()
        content = soul.read_text(encoding="utf-8") if exists else ""
        return _ok(rid, {"profile": name, "content": content, "exists": exists})
    except (ValueError, FileNotFoundError, FileExistsError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.soul.set")
def _(rid, params: dict, _exact=_exact, _profile_dir=_profile_dir) -> dict:
    try:
        p = _exact(params, {"profile", "content"}, "newcc.profiles.soul.set")
        name, profile_dir = _profile_dir(str(p["profile"]))
        content = str(p["content"])
        from utils import atomic_write_text

        atomic_write_text(
            profile_dir / "SOUL.md",
            content,
            preserve_mode=True,
            create_mode=0o644,
        )
        return _ok(rid, {"profile": name, "content": content})
    except (ValueError, FileNotFoundError, FileExistsError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.export")
def _(rid, params: dict, _exact=_exact) -> dict:
    try:
        p = _exact(params, {"profile", "output_path"}, "newcc.profiles.export")
        from oria_core_cli.profiles import export_profile

        path = export_profile(str(p["profile"]), str(p["output_path"]))
        return _ok(rid, {"path": str(path)})
    except (ValueError, FileNotFoundError, FileExistsError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.import")
def _(rid, params: dict, _exact=_exact, _profile_payload=_profile_payload, _profile_by_name=_profile_by_name) -> dict:
    try:
        p = _exact(params, {"archive_path", "name"}, "newcc.profiles.import")
        from oria_core_cli.profiles import import_profile

        path = import_profile(
            str(p["archive_path"]),
            name=None if p["name"] is None else str(p["name"]),
        )
        return _ok(rid, {"profile": _profile_payload(_profile_by_name(path.name))})
    except (ValueError, FileNotFoundError, FileExistsError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.active.get")
def _(rid, params: dict, _exact=_exact) -> dict:
    try:
        _exact(params, set(), "newcc.profiles.active.get")
        from oria_core_cli.profiles import get_active_profile

        return _ok(rid, {"active": get_active_profile() or "default"})
    except ValueError as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


@method("newcc.profiles.active.set")
def _(rid, params: dict, _exact=_exact) -> dict:
    try:
        p = _exact(params, {"profile"}, "newcc.profiles.active.set")
        from oria_core_cli.profiles import normalize_profile_name, set_active_profile

        profile = normalize_profile_name(str(p["profile"] or ""))
        set_active_profile(profile)
        return _ok(rid, {"active": profile})
    except (ValueError, FileNotFoundError) as exc:
        return _err(rid, 4006, str(exc))
    except Exception as exc:
        return _err(rid, 5016, str(exc))


def register(server) -> None:
    """Bind this module's handlers onto ``server``'s globals and registry."""
    _registry.install(server)

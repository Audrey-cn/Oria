"""Import user-owned profile credentials while an authenticated Desktop is attached."""
import logging
import re

_SECRET_KEY = re.compile(r"(?:^|_)(?:API_KEY|APIKEY|TOKEN|PASSWORD|SECRET|PRIVATE_KEY|ACCESS_KEY|ACCESS_KEY_ID)(?:_\d+)?$", re.I)


def secret_key(key):
    return bool(_SECRET_KEY.search(key))


def profile_homes(root):
    from oria_core_constants import PROFILE_ID_RE
    homes = [("default", root)]
    profiles = root / "profiles"
    if profiles.is_dir() and not profiles.is_symlink():
        homes.extend((p.name, p) for p in profiles.iterdir() if p.is_dir() and not p.is_symlink()
                     and p.name != "default" and PROFILE_ID_RE.fullmatch(p.name))
    return homes


def migrate_attached_profiles(root, host):
    from agent.desktop_vault import fetch_profile_secrets, invalidate_profile_secrets, retire_profile_plaintext, vault_profile_for_home
    from agent.secret_scope import load_env_file, _is_global_env
    from oria_core_cli.config import (
        _env_write_lock, env_write_refusal, invalidate_env_cache, is_managed, validate_env_var_name_for_write,
    )
    from oria_core_cli.credential_lifecycle import _scrub_config_yaml_mirrors
    from oria_core_constants import reset_oria_core_home_override, set_oria_core_home_override
    from oria_core_provider_reference import profile_mutation_fence

    for name, home in profile_homes(root):
        profile = vault_profile_for_home(home)
        if name != profile:
            continue
        path = home / ".env"
        if not profile or not path.is_file() or path.is_symlink():
            continue
        token = set_oria_core_home_override(home)
        try:
            if is_managed():
                continue
            with profile_mutation_fence(home), _env_write_lock(path):
                values = load_env_file(path)
                keys = []
                for key, value in values.items():
                    if _is_global_env(key) or not secret_key(key) or not value or value.startswith("$") or "://" in value:
                        continue
                    try:
                        validate_env_var_name_for_write(key)
                    except ValueError:
                        continue
                    if not env_write_refusal(key, "remove"):
                        keys.append(key)
                if keys:
                    # The reference works while the value is still in .env, and
                    # remains valid if the host commits before this process exits.
                    for key in keys:
                        _scrub_config_yaml_mirrors(values[key], "${" + key + "}")
                    reply = host("oria.vault.profile_migrate", {"profile": profile, "keys": keys})
                    migrated = reply.get("migrated", []) if isinstance(reply, dict) else []
                    for key in migrated:
                        if key in keys:
                            retire_profile_plaintext(profile, key, values[key])
                            if home == root:
                                from tui_gateway.launch_profile_policy import forget_launch_credential
                                forget_launch_credential(key, {values[key]})
                    invalidate_profile_secrets(profile)
                    fetch_profile_secrets(profile)
                    invalidate_env_cache()
        except Exception:
            logging.getLogger(__name__).warning("Desktop profile credential migration could not complete.")
        finally:
            reset_oria_core_home_override(token)

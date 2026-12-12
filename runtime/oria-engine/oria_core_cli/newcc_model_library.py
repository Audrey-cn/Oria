"""NewCC's shared model library, scoped only to model/credential resolution.

Profiles retain their config, tool secrets and execution policy. A managed NewCC
process explicitly opts into using the instance root's provider library and auth
store while resolving an LLM route. No library data is written into a Profile.
"""
from __future__ import annotations

import copy
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
import os

_resolving_library = ContextVar("newcc_resolving_model_library", default=False)
_library_snapshot = ContextVar("newcc_model_library_config", default=None)


def model_library_home():
    if os.environ.get("NEW_CC_GLOBAL_MODEL_LIBRARY") != "1":
        return None
    from agent.safe_worker_policy import _current_policy
    worker = _current_policy()
    if worker is not None and worker.ignore_user_config:
        return None
    from oria_core_constants import get_default_oria_core_root
    from agent.desktop_vault import vault_profile_for_home
    from oria_core_constants import get_oria_core_home
    if vault_profile_for_home(get_oria_core_home()) not in (None, "default"):
        # The shared auth store would bind the root profile's Desktop credentials.
        return None
    return get_default_oria_core_root()


@contextmanager
def model_library_scope(config=None):
    """Temporarily use global model auth while retaining the selected routing."""
    home = model_library_home()
    if home is None or _resolving_library.get():
        yield
        return
    from oria_core_cli import config as cfg
    from oria_core_cli import runtime_provider as runtime
    from oria_core_cli.provider_auth_lifecycle import _profile_scope

    selected = copy.deepcopy(config if config is not None else runtime.load_config())
    token = _resolving_library.set(True)
    try:
        with _profile_scope(home):
            library = cfg.load_config()
            for key in ("providers", "custom_providers"):
                if key in library:
                    selected[key] = copy.deepcopy(library[key])
                else:
                    selected.pop(key, None)
            with runtime.frozen_runtime_config(selected):
                snapshot_token = _library_snapshot.set(runtime.load_config())
                try:
                    yield
                finally:
                    _library_snapshot.reset(snapshot_token)
    finally:
        _resolving_library.reset(token)


def using_model_library(function):
    @wraps(function)
    def scoped(*args, **kwargs):
        if model_library_home() is None or _resolving_library.get():
            return function(*args, **kwargs)
        with model_library_scope():
            result = function(*args, **kwargs)
            if isinstance(result, dict) and callable(result.get("api_key")):
                # Token providers may refresh later on another thread. Keep the
                # model auth scope on that read without changing the tool scope.
                from oria_core_cli.runtime_provider import load_config
                config = load_config()
                key_provider = result["api_key"]
                def scoped_key(*key_args, **key_kwargs):
                    with model_library_scope(config=config):
                        return key_provider(*key_args, **key_kwargs)
                result["api_key"] = scoped_key
            return result
    return scoped


def active_model_library_config():
    """The routing snapshot for auxiliary helpers already inside resolution."""
    snapshot = _library_snapshot.get()
    return copy.deepcopy(snapshot) if snapshot is not None else None

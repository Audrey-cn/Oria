"""Translate legacy engine variables at process and plugin boundaries."""
import os
import re
import sys
from pathlib import Path


_PREFIXES = (
    ("HERMES_", "ORIA_CORE_"),
    ("_HERMES_", "_ORIA_CORE_"),
    ("NEW_CC_HERMES_", "NEW_CC_ORIA_CORE_"),
)
_DOTENV_REFERENCE = re.compile(r"(?<=\$\{)(?:_?HERMES_|NEW_CC_HERMES_)[A-Za-z0-9_]+")


def canonical_key(key):
    for old, new in _PREFIXES:
        if key.startswith(old):
            return new + key[len(old):]
    return key


def consume_legacy_keys(environ):
    """Normalize once before secret filtering. Explicit canonical values take precedence."""
    for key in tuple(environ):
        canonical = canonical_key(key)
        if key != canonical:
            environ.setdefault(canonical, environ[key])
            del environ[key]


def normalize_assignments(assignments):
    assignments = list(assignments)
    names = {name for name, _ in assignments}
    for name, value in assignments:
        canonical = canonical_key(name)
        if canonical != name and canonical in names:
            continue
        if value is not None:
            value = _DOTENV_REFERENCE.sub(lambda match: canonical_key(match[0]), value)
        yield canonical, value


def expose_plugin_environment(environ):
    """The isolated plugin's already profile-filtered environment is authoritative."""
    for key, value in tuple(environ.items()):
        for old, new in _PREFIXES:
            if key.startswith(new):
                environ[old + key[len(new):]] = value
                break


def _legacy_hermes_runtime_loaded():
    for suffix in ("constants", "cli"):
        legacy = sys.modules.get(f"hermes_{suffix}")
        if legacy is not None and legacy is not sys.modules.get(f"oria_core_{suffix}"):
            return True
    return False


def _legacy_path(environ, key):
    value = environ.get(key, "").strip()
    return Path(os.path.expandvars(os.path.expanduser(value))) if value else None


def _native_hermes_home(path, local):
    if path is None:
        return False
    root = path.parent.parent if path.parent.name == "profiles" else path
    return (
        root.name.casefold() == ".hermes"
        or (local and os.path.normcase(str(root)) == os.path.normcase(str(Path(local) / "hermes")))
        or (root / "hermes-agent" / "hermes_cli").is_dir()
    )


def _native_hermes_lock_dir(path, local):
    if path is None:
        return False
    parts = tuple(part.casefold() for part in path.parts)
    if ".hermes" in parts or parts[-2:] == ("hermes", "gateway-locks"):
        return True
    if local:
        native = Path(os.path.abspath(Path(local) / "hermes"))
        return Path(os.path.abspath(path)).is_relative_to(native)
    return False


def consume_process_environment(environ):
    """A shell shared with a native installation must not select its data or profile."""
    local = environ.get("LOCALAPPDATA")
    native_home = _native_hermes_home(_legacy_path(environ, "HERMES_HOME"), local)
    native_lock = _native_hermes_lock_dir(_legacy_path(environ, "HERMES_GATEWAY_LOCK_DIR"), local)
    if environ is os.environ and _legacy_hermes_runtime_loaded():
        # A pre-rename process still reads these keys. Removing its home sends it to ~/.hermes.
        if native_home:
            return
        for key in tuple(environ):
            canonical = canonical_key(key)
            if canonical != key and not (native_lock and key == "HERMES_GATEWAY_LOCK_DIR"):
                environ.setdefault(canonical, environ[key])
        return
    if native_home:
        for key in tuple(environ):
            if canonical_key(key) != key:
                del environ[key]
    elif native_lock:
        del environ["HERMES_GATEWAY_LOCK_DIR"]
    consume_legacy_keys(environ)


consume_process_environment(os.environ)

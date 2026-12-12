"""Translate legacy engine variables at process and plugin boundaries."""
import os
import re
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


def consume_process_environment(environ):
    """A shell shared with a native installation must not select its data or profile."""
    legacy = environ.get("HERMES_HOME", "").strip()
    if legacy:
        path = Path(os.path.expandvars(os.path.expanduser(legacy)))
        root = path.parent.parent if path.parent.name == "profiles" else path
        local = environ.get("LOCALAPPDATA")
        native = root.name.casefold() == ".hermes" or (
            local and os.path.normcase(str(root)) == os.path.normcase(str(Path(local) / "hermes"))
        ) or (root / "hermes-agent" / "hermes_cli").is_dir()
        if native:
            for key in tuple(environ):
                if canonical_key(key) != key:
                    del environ[key]
    consume_legacy_keys(environ)


consume_process_environment(os.environ)

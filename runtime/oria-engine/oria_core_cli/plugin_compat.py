"""Read the plugin ABI used by earlier installations alongside Oria Core's ABI."""
from __future__ import annotations

from importlib import import_module
from importlib.util import find_spec, spec_from_loader
import sys

_LEGACY_GROUPS = {
    "oria_core.plugins": "hermes_agent.plugins",
    "oria_core.plugin_capabilities": "hermes_agent.plugin_capabilities",
    "oria_core.memory_providers": "hermes_agent.memory_providers",
}


def select_entry_points(entries, group):
    """Prefer Oria registrations and keep legacy plugins with distinct names."""
    def select(name):
        if hasattr(entries, "select"):
            return list(entries.select(group=name))
        if isinstance(entries, dict):
            return entries.get(name, ())
        return [entry for entry in entries if entry.group == name]

    current = list(select(group))
    names = {entry.name for entry in current}
    legacy = _LEGACY_GROUPS.get(group)
    if legacy:
        current.extend(entry for entry in select(legacy) if entry.name not in names)
    return current


def version_requirement(manifest):
    return manifest.get("requires_oria_core", manifest.get("requires_hermes", ""))


def _accept_legacy_keywords(function):
    """Adapt released keyword arguments on exported Python plugin callables."""
    import functools
    import inspect

    if not inspect.isfunction(function) or getattr(function, "_oria_core_legacy_keywords", False):
        return function
    code = function.__code__
    names = code.co_varnames[:code.co_argcount + code.co_kwonlyargcount]
    keywords = {name.replace("oria_core", "hermes"): name for name in names if "oria_core" in name}
    if not keywords:
        return function

    @functools.wraps(function)
    def call(*args, **kwargs):
        for old, new in keywords.items():
            if old in kwargs:
                previous = kwargs.pop(old)
                kwargs.setdefault(new, previous)
        return function(*args, **kwargs)

    if inspect.iscoroutinefunction(function):
        invoke = call

        @functools.wraps(function)
        async def call(*args, **kwargs):
            return await invoke(*args, **kwargs)
    call._oria_core_legacy_keywords = True
    return call


def _compatible_export(value):
    if isinstance(value, type):
        init = vars(value).get("__init__")
        wrapped = _accept_legacy_keywords(init)
        if wrapped is not init:
            value.__init__ = wrapped
        return value
    return _accept_legacy_keywords(value)


def legacy_symbol_reader(namespace, fallback=None):
    """Resolve old Python plugin imports without adding obsolete names to the canonical API."""
    def read(name):
        canonical = name.replace("Hermes", "OriaCore").replace("hermes", "oria_core").replace("HERMES", "ORIA_CORE")
        if canonical != name and canonical in namespace:
            return _compatible_export(namespace[canonical])
        if fallback is not None:
            return fallback(name)
        raise AttributeError(f"module {namespace['__name__']!r} has no attribute {name!r}")
    return read


def initialize_memory_provider(provider, session_id, keywords):
    """Old providers receive the same profile home under their supported spelling."""
    import inspect

    params = inspect.signature(provider.initialize).parameters
    accepts_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    kwargs = dict(keywords)
    if accepts_kwargs or "hermes_home" in params:
        kwargs["hermes_home"] = keywords["oria_core_home"]
    if not accepts_kwargs and "oria_core_home" not in params:
        kwargs.pop("oria_core_home", None)
    return provider.initialize(session_id=session_id, **kwargs)


class _LegacyPluginImports:
    """Keep old plugins on the same module objects, ABCs and registries as the host."""
    def find_spec(self, fullname, path=None, target=None):
        top, dot, rest = fullname.partition(".")
        if top == "hermes_plugins":
            canonical = "oria_core_plugins" + dot + rest
            if canonical not in sys.modules:
                return None
            package = hasattr(sys.modules[canonical], "__path__")
        elif top.startswith("hermes_"):
            canonical = "oria_core_" + top[len("hermes_"):] + dot + rest
            try:
                original = find_spec(canonical)
            except (ValueError, ModuleNotFoundError):
                return None
            if original is None:
                return None
            package = original.submodule_search_locations is not None
        else:
            return None
        spec = spec_from_loader(fullname, self, is_package=package)
        spec.loader_state = canonical
        return spec

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        canonical = import_module(module.__spec__.loader_state)
        # Older plugins import both the original module and its public home/config accessors.
        for name, value in tuple(vars(canonical).items()):
            legacy = name.replace("OriaCore", "Hermes").replace("oria_core", "hermes").replace("ORIA_CORE", "HERMES")
            if legacy != name:
                vars(canonical).setdefault(legacy, _compatible_export(value))
            elif not name.startswith("_") and getattr(value, "__module__", None) == canonical.__name__:
                vars(canonical)[name] = _compatible_export(value)
        sys.modules[module.__name__] = canonical


def enable_legacy_imports():
    if not any(isinstance(finder, _LegacyPluginImports) for finder in sys.meta_path):
        sys.meta_path.insert(0, _LegacyPluginImports())

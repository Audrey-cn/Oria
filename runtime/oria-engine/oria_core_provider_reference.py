"""Profile-scoped serialization and validation for durable provider references.

The existing Hermes config remains the sole provider authority.  This module
stores no provider state: its advisory file only serializes a validation/write
span across processes.  Lock order is always this fence before an owner lock.
"""

from __future__ import annotations

from contextlib import contextmanager, nullcontext
import copy
import json
from pathlib import Path
import threading
import time
from typing import Any, Callable, Iterator

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows
    fcntl = None
try:
    import msvcrt
except ImportError:  # pragma: no cover - POSIX
    msvcrt = None


_LOCK_TIMEOUT_SECONDS = 30.0
_locks_guard = threading.Lock()
_profile_locks: dict[str, threading.RLock] = {}
_profile_holders: dict[str, threading.local] = {}


def _profile_key(profile_home: Path) -> str:
    return str(Path(profile_home).expanduser().resolve())


def _local_state(profile_home: Path) -> tuple[threading.RLock, threading.local]:
    key = _profile_key(profile_home)
    with _locks_guard:
        return (
            _profile_locks.setdefault(key, threading.RLock()),
            _profile_holders.setdefault(key, threading.local()),
        )


@contextmanager
def profile_mutation_fence(profile_home: Path) -> Iterator[None]:
    """Hold one Profile's re-entrant cross-process mutation fence.

    The lock file predates the broader name and intentionally stays unchanged:
    existing processes using :func:`provider_reference_fence` must serialize
    with channel and pairing mutations during rolling upgrades.
    """

    home = Path(profile_home).expanduser().resolve()
    local_lock, holder = _local_state(home)
    with local_lock:
        depth = getattr(holder, "depth", 0)
        if depth:
            holder.depth = depth + 1
            try:
                yield
            finally:
                holder.depth -= 1
            return

        lock_path = home / ".provider-references.lock"
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        if msvcrt is not None and (
            not lock_path.exists() or lock_path.stat().st_size == 0
        ):
            lock_path.write_text(" ", encoding="utf-8")
        handle = lock_path.open("r+" if msvcrt is not None else "a+", encoding="utf-8")
        try:
            deadline = time.monotonic() + _LOCK_TIMEOUT_SECONDS
            while fcntl is not None or msvcrt is not None:
                try:
                    if fcntl is not None:
                        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    else:  # pragma: no cover - Windows
                        handle.seek(0)
                        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except (BlockingIOError, OSError, PermissionError):
                    if time.monotonic() >= deadline:
                        raise TimeoutError(
                            f"timed out waiting for Profile mutation fence: {home}"
                        )
                    time.sleep(0.05)
            holder.depth = 1
            try:
                yield
            finally:
                holder.depth = 0
                if fcntl is not None:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
                elif msvcrt is not None:  # pragma: no cover - Windows
                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        finally:
            handle.close()


@contextmanager
def provider_reference_fence(profile_home: Path) -> Iterator[None]:
    """Backward-compatible provider-reference view of the Profile fence."""

    from oria_core_cli.newcc_model_library import model_library_home
    library_home = model_library_home()
    shared = (profile_mutation_fence(library_home)
              if library_home is not None and _profile_key(library_home) != _profile_key(profile_home)
              else nullcontext())
    # Shared definitions and Profile routes must not race a global deletion.
    # Always acquire the global fence before the target Profile's fence.
    with shared, profile_mutation_fence(profile_home):
        yield


def _raw_config(profile_home: Path) -> dict[str, Any]:
    from oria_core_cli.config import read_user_config_raw

    return read_user_config_raw(Path(profile_home) / "config.yaml")


def provider_reference_state(config: dict[str, Any] | None) -> tuple[str, ...]:
    """Return only provider-bearing config fields for change detection."""

    config = config if isinstance(config, dict) else {}
    values: list[str] = []
    for registry_key in ("providers", "custom_providers"):
        registry = config.get(registry_key)
        if registry:
            values.append(
                f"{registry_key}:"
                + json.dumps(
                    registry,
                    sort_keys=True,
                    separators=(",", ":"),
                    default=str,
                )
            )
    model = config.get("model")
    if isinstance(model, dict):
        provider = str(model.get("provider") or "").strip().lower()
        if provider not in {"", "auto"}:
            values.append(f"model:{provider}")
    from oria_core_cli.fallback_config import iter_fallback_provider_references

    for index, provider in enumerate(iter_fallback_provider_references(config)):
        values.append(f"fallback:{index}:{str(provider or '').strip().lower()}")
    auxiliary = config.get("auxiliary")
    if isinstance(auxiliary, dict):
        for name, row in sorted(auxiliary.items(), key=lambda item: str(item[0])):
            if isinstance(row, dict):
                provider = str(row.get("provider") or "").strip().lower()
                if provider not in {"", "auto"}:
                    values.append(f"auxiliary:{name}:{provider}")
    return tuple(values)


@contextmanager
def provider_config_write_guard(
    profile_home: Path,
    proposed: dict[str, Any],
    *,
    owner_lock: Any,
    read_current: Callable[[], dict[str, Any]],
    baseline: tuple[str, ...] | None = None,
    intentional_provider_owner: bool = False,
) -> Iterator[None]:
    """Lock/validate only when a config mutation changes provider references."""

    with provider_reference_fence(profile_home):
        with owner_lock:
            current = read_current()
            current_state = provider_reference_state(current)
            proposed_state = provider_reference_state(proposed)
            if baseline is not None and current_state != baseline:
                raise RuntimeError("stale provider-bearing config write")
            if (
                baseline is None
                and not intentional_provider_owner
                and current_state != proposed_state
            ):
                validate_config_provider_references(profile_home, proposed)
                raise RuntimeError(
                    "provider baseline required for provider-bearing config mutation"
                )
            if current_state != proposed_state:
                validate_config_provider_references(profile_home, proposed)
            yield


def mutate_profile_config(
    profile_home: Path,
    mutate: Callable[[dict[str, Any]], Any],
    *,
    write_current: Callable[[dict[str, Any]], None] | None = None,
    read_current: Callable[[], dict[str, Any]] | None = None,
    owner_lock: Any | None = None,
    after_write: Callable[[Any], None] | None = None,
) -> Any:
    """Apply one field-scoped mutation to the latest exact Profile config."""

    from oria_core_cli.config import _CONFIG_LOCK, read_user_config_raw

    home = Path(profile_home).expanduser().resolve()
    path = home / "config.yaml"
    read = read_current or (lambda: read_user_config_raw(path))
    if write_current is None:
        from oria_core_cli.config import atomic_config_replace

        write_current = lambda current: atomic_config_replace(path, current)

    def _propose(current: dict[str, Any]) -> tuple[dict[str, Any], Any]:
        proposed = copy.deepcopy(current)
        return proposed, mutate(proposed)

    with provider_reference_fence(home):
        with owner_lock if owner_lock is not None else nullcontext():
            with _CONFIG_LOCK:
                current = read()
                proposed, result = _propose(current)
                validate_config_provider_references(home, proposed)
                write_current(proposed)
                if after_write is not None:
                    after_write(result)
                return result


def _configured_custom_aliases(config: dict[str, Any]) -> set[str]:
    from oria_core_cli.providers import custom_provider_aliases

    aliases: set[str] = set()
    providers = config.get("providers")
    if isinstance(providers, dict):
        for key, entry in providers.items():
            if isinstance(entry, dict):
                aliases.update(
                    custom_provider_aliases(str(entry.get("name") or key), str(key))
                )
    custom = config.get("custom_providers")
    if isinstance(custom, list):
        for entry in custom:
            if isinstance(entry, dict):
                aliases.update(custom_provider_aliases(str(entry.get("name") or "")))
    return {alias.lower() for alias in aliases}


def validate_provider_reference(
    profile_home: Path,
    provider: Any,
    *,
    config: dict[str, Any] | None = None,
) -> None:
    """Reject a provider absent from the active model library authority."""

    value = str(provider or "").strip().lower()
    if value in {"", "auto", "default", "custom"}:
        return
    config = config if isinstance(config, dict) else _raw_config(profile_home)
    from oria_core_cli.newcc_model_library import model_library_home
    library_home = model_library_home()
    if library_home is not None and _profile_key(library_home) != _profile_key(profile_home):
        config = _raw_config(library_home)
    if value in _configured_custom_aliases(config):
        return
    from oria_core_cli.auth import PROVIDER_REGISTRY
    from oria_core_cli.providers import get_provider

    if value in PROVIDER_REGISTRY or get_provider(value, allow_network=False) is not None:
        return
    raise ValueError(f"provider is not configured for this Profile: {value}")


def validate_config_provider_references(
    profile_home: Path, config: dict[str, Any]
) -> None:
    """Validate default, fallback, and auxiliary references in a proposed config."""

    model = config.get("model")
    if isinstance(model, dict):
        validate_provider_reference(profile_home, model.get("provider"), config=config)
    from oria_core_cli.fallback_config import iter_fallback_provider_references

    for provider in iter_fallback_provider_references(config):
        validate_provider_reference(profile_home, provider, config=config)
    auxiliary = config.get("auxiliary")
    if isinstance(auxiliary, dict):
        for row in auxiliary.values():
            if isinstance(row, dict):
                validate_provider_reference(profile_home, row.get("provider"), config=config)


def validate_session_provider_reference(
    profile_home: Path, model_config: Any
) -> None:
    """Validate the explicit top-level provider in a SessionDB model config."""

    if isinstance(model_config, str):
        import json

        try:
            model_config = json.loads(model_config)
        except (TypeError, json.JSONDecodeError):
            return
    if isinstance(model_config, dict) and "provider" in model_config:
        validate_provider_reference(profile_home, model_config.get("provider"))
    if isinstance(model_config, dict):
        runtime_lock = model_config.get("browser_model_lock")
        if isinstance(runtime_lock, dict) and "provider" in runtime_lock:
            validate_provider_reference(profile_home, runtime_lock.get("provider"))


def validate_cron_provider_references(profile_home: Path, jobs: list[Any]) -> None:
    """Validate direct and snapshot provider identities for cron records."""

    config = _raw_config(profile_home)
    for job in jobs:
        if not isinstance(job, dict):
            continue
        validate_provider_reference(profile_home, job.get("provider"), config=config)
        validate_provider_reference(
            profile_home, job.get("provider_snapshot"), config=config
        )

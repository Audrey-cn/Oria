"""Ephemeral desktop credentials at the tool boundary. Never merge them into os.environ."""
from __future__ import annotations

import contextlib
import contextvars
import functools
import hashlib
import json
import weakref
from pathlib import Path
from threading import RLock

# A native Desktop connection owns the instance-wide profile store. Tool grants
# below remain independently fenced to their live session and execution.
_profile_host = None
_profile_root = None
_profile_cache = {}
_redaction_homes = set()
_profile_epoch = 0
_profile_lock = RLock()
_live_scopes = weakref.WeakValueDictionary()


class _ProfileScope(dict):
    """A normal per-turn secret mapping, tracked only while its caller retains it."""

    def overlay(self, values):
        for key in self.vault_keys | (values.keys() - self.managed_keys):
            old = self.get(key)
            if old and old != values.get(key):
                self.retired.setdefault(key, set()).add(hashlib.sha256(old.encode()).digest())
        for key in self.vault_keys - values.keys():
            previous = self.underlay.pop(key, None)
            if previous is None:
                self.pop(key, None)
            else:
                self[key] = previous
        for key, value in values.items():
            if key not in self.managed_keys:
                self.underlay.setdefault(key, self.get(key))
                self[key] = value
        self.vault_keys = values.keys() - self.managed_keys


def live_profile_scope(home, base, managed):
    profile = vault_profile_for_home(home)
    if profile is None:
        return base
    while True:
        fetch_profile_secrets(profile)
        with _profile_lock:
            if vault_profile_for_home(home) != profile:
                return base
            if profile not in _profile_cache:
                continue
            scope = _ProfileScope(base)
            scope.root = _profile_root
            scope.profile = profile
            scope.managed_keys = set(managed)
            scope.retired = {}
            scope.underlay = {}
            scope.vault_keys = set()
            scope.overlay(_profile_cache[profile])
            _live_scopes[id(scope)] = scope
            return scope


def retire_profile_plaintext(profile, key, value):
    """A migrated/deleted file entry no longer backs an already-installed scope."""
    with _profile_lock:
        for scope in list(_live_scopes.values()):
            if scope.root != _profile_root or scope.profile != profile:
                continue
            if scope.underlay.get(key) == value:
                scope.underlay.pop(key, None)
            if key not in scope.vault_keys and key not in scope.managed_keys and scope.get(key) == value:
                scope.pop(key, None)


def current_request_credential(provider, requested_provider, credential):
    """Rebind a request-local client if its profile credential changed during the turn."""
    from agent.secret_scope import current_secret_scope
    scope = current_secret_scope()
    if not isinstance(scope, _ProfileScope) or not scope.retired or not isinstance(credential, str):
        return credential
    from oria_core_cli.auth import PROVIDER_REGISTRY
    names = getattr(PROVIDER_REGISTRY.get(provider), "api_key_env_vars", ())
    if provider == "custom":
        from oria_core_cli.runtime_provider import _get_named_custom_provider
        names = ((_get_named_custom_provider(requested_provider) or {}).get("key_env"),)
    if provider == "anthropic":
        names = (*names, "ANTHROPIC_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN")
    digest = hashlib.sha256(credential.encode()).digest()
    with _profile_lock:
        for key, retired in scope.retired.items():
            base, _, suffix = key.rpartition("_")
            if (key in names or (suffix.isdigit() and base in names)) and digest in retired:
                value = scope.get(key)
                if not value:
                    raise RuntimeError("The active provider credential was disconnected.")
                return value
    return credential


def _publish_profile(profile, values):
    from agent.redact import set_desktop_profile_redactions
    home = _profile_root if profile == "default" else _profile_root / "profiles" / profile
    set_desktop_profile_redactions(home, values.values())
    _redaction_homes.add(home)
    _profile_cache[profile] = values
    for scope in list(_live_scopes.values()):
        if scope.root == _profile_root and scope.profile == profile:
            scope.overlay(values)


def _retire_host_scopes():
    from agent.redact import set_desktop_profile_redactions
    if _profile_root is not None:
        for home in _redaction_homes:
            set_desktop_profile_redactions(home, ())
        _redaction_homes.clear()
    for scope in list(_live_scopes.values()):
        scope.overlay({})


def attach_profile_host(host, root, snapshots=None):
    global _profile_host, _profile_root
    with _profile_lock:
        _retire_host_scopes()
        _profile_host = host
        _profile_root = Path(root).resolve()
        invalidate_profile_secrets()
        for profile, values in (snapshots or {}).items():
            _publish_profile(profile, values)


def detach_profile_host(host):
    global _profile_host, _profile_root
    with _profile_lock:
        if _profile_host is host:
            _retire_host_scopes()
            _profile_host = _profile_root = None
            invalidate_profile_secrets()


def vault_profile_for_home(home):
    root = _profile_root
    if root is None:
        return None
    target = Path(home).absolute()
    if target != target.resolve():
        return None
    if target == root:
        return "default"
    from oria_core_constants import PROFILE_ID_RE
    if target.name != "default" and target.parent == root / "profiles" and PROFILE_ID_RE.fullmatch(target.name):
        return target.name
    return None


def invalidate_profile_secrets(profile=None):
    global _profile_epoch
    with _profile_lock:
        _profile_epoch += 1
        if profile is None:
            _profile_cache.clear()
        else:
            _profile_cache.pop(profile, None)


def fetch_profile_secrets(profile):
    profile = profile or "default"
    while True:
        with _profile_lock:
            host, epoch = _profile_host, _profile_epoch
            if host is None:
                return {}
            if profile in _profile_cache:
                return dict(_profile_cache[profile])
        reply = host("oria.vault.profile_secrets", {"profile": profile})
        values = parse_profile_reply(reply)
        with _profile_lock:
            if _profile_host is not host:
                return {}
            if epoch == _profile_epoch:
                _publish_profile(profile, values)
                return dict(values)


def parse_profile_reply(reply):
    values = reply.get("secrets") if isinstance(reply, dict) else None
    if not isinstance(values, dict) or not all(isinstance(k, str) and isinstance(v, str)
                                               for k, v in values.items()):
        raise RuntimeError("Desktop profile credential vault unavailable.")
    from agent.secret_scope import _is_global_env
    return {k: v for k, v in values.items() if not _is_global_env(k)}


def profile_secrets_for_home(home):
    profile = vault_profile_for_home(home)
    return fetch_profile_secrets(profile) if profile else {}


def update_profile_secret(home, key, value):
    global _profile_epoch
    with _profile_lock:
        host = _profile_host
        profile = vault_profile_for_home(home)
    if host is None or profile is None:
        raise RuntimeError("Desktop profile credential vault is not attached.")
    try:
        reply = host("oria.vault.profile_update", {"profile": profile, "key": key, "value": value})
        if not isinstance(reply, dict) or reply.get("ok") is not True:
            raise RuntimeError("Desktop profile credential update failed.")
        with _profile_lock:
            if _profile_host is not host:
                raise RuntimeError("Desktop profile credential host disconnected.")
            _profile_epoch += 1
            if profile in _profile_cache:
                values = dict(_profile_cache[profile])
                if value is None:
                    values.pop(key, None)
                else:
                    values[key] = value
                _publish_profile(profile, values)
        return reply.get("found", False)
    except Exception:
        with _profile_lock:
            if _profile_host is host:
                invalidate_profile_secrets(profile)
        raise


_host = contextvars.ContextVar("oria_vault_host", default=None)
_execution_id = contextvars.ContextVar("oria_vault_execution_id", default=None)
_output_host = contextvars.ContextVar("oria_vault_output_host", default=None)
_env = contextvars.ContextVar("oria_vault_execution_env", default=None)
_UNAVAILABLE = "[REDACTED: vault unavailable]"


@contextlib.contextmanager
def bind_vault_host(call, *, output_host=None):
    token = _host.set(call)
    output_token = _output_host.set(output_host or call)
    try:
        yield
    finally:
        _output_host.reset(output_token)
        _host.reset(token)


def vault_host_bound():
    return _host.get() is not None


def clear_vault_bindings():
    """Detach a copied worker context before a process outlives its tool call."""
    _env.set(None)
    _execution_id.set(None)
    _host.set(None)
    _output_host.set(None)


def execution_env():
    return _env.get() or {}


class _OutputStream:
    """The reader retains only a redaction handle, never execution grants."""
    def __init__(self, host, stream_id):
        self._host = host
        self._id = stream_id
        self._failed = not stream_id

    def _request(self, method, **payload):
        if self._failed and method != "oria.vault.stream.close":
            return _UNAVAILABLE
        if self._id:
            try:
                reply = self._host(method, {"streamId": self._id, **payload})
                if isinstance(reply, dict) and isinstance(reply.get("output"), str):
                    return _UNAVAILABLE if self._failed else reply["output"]
            except Exception:
                pass
        self._failed = True
        return _UNAVAILABLE

    def push(self, text):
        return "".join(self._request("oria.vault.stream.push", text=text[start:start + 32768])
                       for start in range(0, len(text), 32768))

    def flush(self):
        try:
            return self._request("oria.vault.stream.close")
        finally:
            self._id = None


def capture_output_stream():
    host = _host.get()
    if host is None:
        return None
    try:
        execution_id = _execution_id.get()
        reply = host("oria.vault.stream.open", {"executionId": execution_id} if execution_id else {})
    except Exception:
        reply = None
    stream_id = reply.get("streamId") if isinstance(reply, dict) else None
    return _OutputStream(_output_host.get(), stream_id)


def _scrub_on_host(call, value):
    # JSON-RPC shares a socket with the running turn. Keep large tool and image
    # results below the frame limit, including six-character JSON escapes.
    if len(json.dumps(value, ensure_ascii=True)) <= 196608:
        reply = call("oria.vault.redact", {"output": value})
        return reply["output"] if isinstance(reply, dict) and "output" in reply else _UNAVAILABLE
    if isinstance(value, str):
        stream = capture_output_stream()
        try:
            output = stream.push(value)
        finally:
            tail = stream.flush()
        return output + tail
    if isinstance(value, list):
        return [_scrub_on_host(call, part) for part in value]
    if isinstance(value, dict):
        return {_scrub_on_host(call, key): _scrub_on_host(call, part) for key, part in value.items()}
    return _UNAVAILABLE


def scrub_tool_output(value):
    call = _host.get()
    if not call or not value:
        return value
    # Match literal values held by this execution even if the user revoked them
    # while the child process ran. The main process also checks the whole vault.
    secrets = sorted(execution_env().items(), key=lambda pair: -len(pair[1]))

    def scrub_snapshot(item):
        if isinstance(item, str):
            for key, secret in secrets:
                if len(secret) >= 6:
                    item = item.replace(secret, f"[REDACTED:{key}]")
            return item
        if isinstance(item, (int, float)) and not isinstance(item, bool):
            masked = scrub_snapshot(str(item))
            return item if masked == str(item) else masked
        if isinstance(item, list):
            return [scrub_snapshot(part) for part in item]
        if isinstance(item, dict):
            return {scrub_snapshot(k): scrub_snapshot(v) for k, v in item.items()}
        return item
    try:
        return _scrub_on_host(call, scrub_snapshot(value))
    except Exception:
        return _UNAVAILABLE


def scrub_tool_result(result):
    if not vault_host_bound():
        return result
    if isinstance(result, str) and result.lstrip().startswith(("{", "[")):
        try:
            decoded = json.loads(result)
        except ValueError:
            pass
        else:
            clean = scrub_tool_output(decoded)
            return result if clean == decoded else json.dumps(clean, ensure_ascii=False)
    return scrub_tool_output(result)


def with_vault_execution(func):
    @functools.wraps(func)
    def wrapped(*args, **kwargs):
        host = _host.get()
        if not host or _env.get() is not None:
            return func(*args, **kwargs)
        try:
            grant = host("oria.vault.execution", {})
        except Exception:
            grant = None
        if not isinstance(grant, dict) or not isinstance(grant.get("env"), dict):
            return json.dumps({"error": "Credential vault unavailable."})
        values = grant["env"]
        execution_id = grant.get("executionId")
        lease = _execution_id.set(execution_id)
        token = _env.set(values)
        try:
            return scrub_tool_result(func(*args, **kwargs))
        finally:
            _env.reset(token)
            values.clear()
            _execution_id.reset(lease)
            if execution_id:
                with contextlib.suppress(Exception):
                    host("oria.vault.execution.release", {"executionId": execution_id})
    return wrapped

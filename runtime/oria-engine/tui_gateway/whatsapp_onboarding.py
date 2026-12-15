"""First-use desktop WhatsApp pairing. Never give the bridge a Profile directory."""

from __future__ import annotations

import hashlib
from importlib.util import find_spec
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import threading

from agent.secret_scope import current_secret_scope
from gateway.whatsapp_runtime import packaged_bridge_node as _packaged_node
from oria_core_cli import config, messaging_management as messaging
from oria_core_cli._subprocess_compat import windows_hide_flags
from oria_core_cli.process_identity import spawn_owned, stop_owned_group_survivors
from oria_core_constants import get_process_oria_core_home
from utils import atomic_write_bytes

_BRIDGE = Path(__file__).resolve().parents[1] / "scripts" / "whatsapp-bridge"
_SESSION = Path("platforms/whatsapp/session")
_KEYS = ("mode", "dm_policy", "allowed_users", "enabled")
_QR = re.compile(r"[a-zA-Z0-9+/_=@-]{8,512}(?:,[a-zA-Z0-9+/_=-]{1,128}){3,5}")
_JID = re.compile(r"([1-9][0-9]{5,14})(?::[0-9]{1,6})?@s\.whatsapp\.net")


class MissingBridge(Exception):
    pass


def packaged_bridge_node() -> str | None:
    return _packaged_node(Path(__file__).resolve().parents[1])


def _managed_bridge_node() -> str | None:
    """Read PM's Node pin without repairing permissions or quarantining corrupt metadata."""
    from pm import Facts, current_target, get_package, paths

    target = current_target()
    # Both lock and facts use PM's packages envelope. Its strict reader never
    # writes .corrupt files or logs a path, even on a damaged installation.
    pin = Facts(paths.lockfile_path(), strict=True).get("node")
    if not pin or not pin.get("version"):
        return None
    archives = pin["artifacts"][target]
    if not isinstance(archives, list):
        archives = [archives]
    identity = (target, tuple(archive["sha256"] for archive in archives))
    for root in dict.fromkeys((paths.store_root(), paths.writable_store_root())):
        metadata = root / "facts.json"
        if metadata.is_symlink() or not metadata.is_file():
            continue
        facts = Facts(metadata, strict=True)
        entry = (facts.get("node") or {}).get("entry")
        if (
            not entry
            or entry in (".", "..")
            or any(c in entry for c in ("/", "\\", ":"))
        ):
            continue
        if not facts.installed("node", pin["version"], root, identity):
            continue
        binary = get_package("node").binary(root / entry, target)
        if (
            binary
            and binary.is_file()
            and binary.resolve(strict=True).is_relative_to(root.resolve())
            and os.access(binary, os.X_OK)
        ):
            return str(binary)
    return None


def bridge_command() -> tuple[str, Path]:
    """Require the gateway's managed runtime and exact install stamp, never npm or PATH."""
    try:
        deps = _BRIDGE / "node_modules"
        for path in (
            *(
                _BRIDGE / name
                for name in (
                    "bridge.js",
                    "bridge_helpers.js",
                    "allowlist.js",
                    "outbound_ids.js",
                    "owner_message_gate.js",
                    "package.json",
                )
            ),
            deps / ".hermes-pkg-hash",
            *(
                deps / name / "package.json"
                for name in (
                    "@whiskeysockets/baileys",
                    "@hapi/boom",
                    "express",
                    "pino",
                    "qrcode-terminal",
                )
            ),
        ):
            if path.resolve(strict=True) != path or not path.is_file():
                raise MissingBridge
        stamp = hashlib.sha256((_BRIDGE / "package.json").read_bytes()).hexdigest()[:16]
        if (deps / ".hermes-pkg-hash").read_text().strip() != stamp or not find_spec(
            "aiohttp"
        ):
            raise MissingBridge
        node = packaged_bridge_node() or _managed_bridge_node()
        if not node or not Path(node).is_absolute() or not os.access(node, os.X_OK):
            raise MissingBridge
        return node, _BRIDGE / "bridge.js"
    except (
        OSError,
        ValueError,
        RuntimeError,
        ImportError,
        LookupError,
        TypeError,
        AttributeError,
    ) as exc:
        raise MissingBridge from exc


def _settings(home):
    return (home / ".env", home / "config.yaml", messaging._restart_marker_path(home))


def check_paths(profile):
    home = messaging.check_onboarding_paths(profile)
    for parent in (home / "whatsapp", home / "platforms", home / "platforms/whatsapp"):
        if parent.is_symlink() or (parent.exists() and not parent.is_dir()):
            raise ValueError("Unsafe session parent")
    for path in (home / "whatsapp/session", home / _SESSION):
        if os.path.lexists(path):
            raise ValueError("Session already exists")
    return home


def check_target(home, profile):
    if check_paths(profile) != home or not config.supports_file_tooling():
        raise ValueError("Cannot update Profile")
    key = "platforms.whatsapp.enabled"
    if config.managed_scope.is_key_managed(key) or config.get_config_backend().locked(
        home, key
    ):
        raise ValueError("Managed channel")
    for key in _KEYS:
        config.require_env_writable("WHATSAPP_" + key.upper(), "set")
    sources = [
        messaging.load_env(),
        messaging.get_secret_source_values(home),
        current_secret_scope() or {},
    ]
    if get_process_oria_core_home() == home:
        sources.append(os.environ)
    for source in sources:
        if any(k.startswith("WHATSAPP_") and v for k, v in source.items()):
            raise ValueError("Existing configuration")
    doc = messaging.load_config()
    runtime = messaging.read_profile_runtime_status(home) or {}
    if (
        isinstance(doc, config.FailedConfigRead)
        or doc.get("whatsapp")
        or (doc.get("platforms") or {}).get("whatsapp")
        or ((doc.get("gateway") or {}).get("platforms") or {}).get("whatsapp")
        or (runtime.get("platforms") or {}).get("whatsapp", {}).get("state")
        == "connected"
    ):
        raise ValueError("Existing channel")
    return bridge_command()


def _credentials(session: Path, jid: str) -> dict[str, bytes]:
    match = _JID.fullmatch(jid)
    if not match or session.is_symlink():
        raise ValueError("Invalid device")
    files = {}
    remaining = 8 * 1024 * 1024
    for path in session.iterdir():
        info = path.lstat()
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or info.st_size > remaining
            or len(files) >= 2048
            or not re.fullmatch(r"[A-Za-z0-9_@.+=-]+\.json", path.name)
        ):
            raise ValueError("Invalid session file")
        files[path.name] = path.read_bytes()
        remaining -= info.st_size
    creds = json.loads(files["creds.json"])
    if (
        creds["me"]["id"] != jid
        or not creds.get("noiseKey")
        or not creds.get("signedIdentityKey")
    ):
        raise ValueError("Invalid credentials")
    return files


class Pairing:
    def __init__(self, command):
        self.command = command
        self._lock = threading.Lock()
        self._closed = False
        self._proc = None
        self.files = {}

    def close(self):
        with self._lock:
            self._closed = True
            self.files.clear()
            if self._proc and self._proc.poll() is None:
                self._proc.kill()

    def pair(self, publish):
        node, script = self.command
        with tempfile.TemporaryDirectory(prefix="oria-wa-") as tmp:
            session = Path(tmp) / "session"
            session.mkdir(mode=0o700)
            env = {
                key: tmp
                for key in (
                    "HOME",
                    "USERPROFILE",
                    "TMPDIR",
                    "TEMP",
                    "TMP",
                    "ORIA_CORE_HOME",
                )
            }
            if os.name == "nt":
                env["SystemRoot"] = os.environ["SystemRoot"]
            if node == packaged_bridge_node():
                env["ELECTRON_RUN_AS_NODE"] = "1"
            env["WHATSAPP_MODE"] = "self-chat"
            with self._lock:
                if self._closed:
                    return
                self._proc = proc = spawn_owned(
                    [
                        node,
                        str(script),
                        "--pair-only",
                        "--pair-json",
                        "--session",
                        str(session),
                    ],
                    purpose="whatsapp-pairing",
                    cwd=str(script.parent),
                    env=env,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    creationflags=windows_hide_flags(),
                )
            jid = ""
            seen_qr = False
            try:
                while line := proc.stdout.readline(8193):
                    if len(line) > 8192:
                        raise ValueError("Invalid bridge output")
                    if not line.startswith(b"{"):
                        continue
                    data = json.loads(line)
                    event = data.get("event")
                    if event == "qr":
                        qr = data["qr"]
                        if jid or not _QR.fullmatch(qr):
                            raise ValueError("Unexpected QR")
                        seen_qr = True
                        publish("waiting", url=qr)
                    elif event == "connected" and seen_qr:
                        jid = data["user"]["id"]
                        publish("scanned")
                    elif event == "error" or (jid and event == "disconnected"):
                        raise ValueError("Bridge disconnected")
                    elif event == "disconnected":
                        publish("starting")
                if proc.wait(timeout=5) != 0 or not jid:
                    raise ValueError("Pairing incomplete")
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
                proc.stdout.close()
                stop_owned_group_survivors(proc.pid, proc=proc)
            files = _credentials(session, jid)
        # Only a completed, verified session outlives the scratch directory.
        with self._lock:
            if self._closed:
                return
            self.files = files
        identity = jid.split("@")[0].split(":")[0]
        publish(
            "ready",
            identity=identity,
            fields={
                "mode": "self-chat",
                "dm_policy": "allowlist",
                "allowed_users": identity,
                "enabled": "true",
            },
        )

    def save(self, profile, home, fields):
        """Caller holds profile_mutation_fence. Reserve exclusively and publish creds last."""
        from gateway.status import acquire_scoped_lock
        from gateway.status_scoped_locks import release_scoped_lock

        identity = str(home / _SESSION)
        acquired, previous = acquire_scoped_lock(
            "whatsapp-session", identity, metadata={"owner_kind": "process"}
        )
        # A reconnect may reacquire a lock it already owns. A new login never may.
        if not acquired or (previous and previous.get("pid") == os.getpid()):
            raise ValueError("Session busy")
        try:
            return self._commit(profile, home, fields)
        finally:
            release_scoped_lock("whatsapp-session", identity)

    def _commit(self, profile, home, fields):
        if not self.files or self.command != check_target(home, profile):
            raise ValueError("Pairing changed")
        previous = {p: p.read_bytes() if p.exists() else None for p in _settings(home)}
        env = {
            f"WHATSAPP_{k.upper()}": os.environ.get(f"WHATSAPP_{k.upper()}")
            for k in fields
            if profile == "default"
        }
        target = home / _SESSION
        target.mkdir(mode=0o700, parents=True, exist_ok=False)
        reserved = target.stat()
        created = []
        try:
            receipt = messaging.update_messaging_platform(
                profile=profile,
                platform_id="whatsapp",
                enabled=True,
                fields=fields,
                clear_fields=[],
            )
            values = messaging.load_env()
            if (
                not receipt["ok"]
                or any(
                    values.get(f"WHATSAPP_{k.upper()}") != v for k, v in fields.items()
                )
                or messaging.load_config()["platforms"]["whatsapp"]["enabled"]
                is not True
            ):
                raise ValueError("Could not verify settings")
            if target.is_symlink() or not os.path.samestat(target.stat(), reserved):
                raise ValueError("Session replaced")
            for name in sorted(self.files, key=lambda n: n == "creds.json"):
                path = target / name
                with path.open("xb") as stream:
                    created.append((path, os.fstat(stream.fileno())))
                    if os.name == "posix":
                        os.fchmod(stream.fileno(), 0o600)
                    stream.write(self.files[name])
            return receipt["generation"]
        except Exception:
            try:
                if not target.is_symlink() and os.path.samestat(
                    target.stat(), reserved
                ):
                    for path, original in created:
                        if path.exists() and os.path.samestat(path.lstat(), original):
                            path.unlink()
                    target.rmdir()
            except OSError:
                pass  # Never remove another writer's files.
            if profile == "default":
                for key, value in env.items():
                    config._publish_env_value(key, value)
            for path, data in previous.items():
                if data is None:
                    path.unlink(missing_ok=True)
                elif not path.exists() or path.read_bytes() != data:
                    atomic_write_bytes(path, data)
            config.invalidate_env_cache()
            raise

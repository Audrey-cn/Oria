"""Owned, isolated messaging SDK probe/installer. No Hermes code or uv is executed."""
import contextlib
import importlib
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import re
import sys

# The manager marks inventory-only processes at launch. Keep their startup
# small; installers preload trusted dependencies before inserting the overlay.
if __name__ != "__main__" or sys.argv[1:] != ["detect"]:
    import importlib.metadata
    import shutil
    import subprocess
    import tempfile
    import time
    import tomllib

    from packaging.markers import Marker, default_environment
    from packaging.requirements import Requirement
    from packaging.utils import canonicalize_name
    from packaging.version import Version

# These are the imports used by plugins/platforms/*/adapter.py (formerly
# gateway/platforms/*.py). Inventory checks module locations; installation
# validates these same imports in a fresh interpreter before publishing.
PLATFORMS = {
    "telegram": ("telegram", {
        "python-telegram-bot": ["telegram", "telegram.ext", "telegram.request"],
    }, []),
    "discord": ("discord", {"discord.py": ["discord", "discord.ext.commands"]}, []),
    "slack": ("slack", {
        "slack-bolt": ["slack_bolt.async_app", "slack_bolt.adapter.socket_mode.async_handler"],
        "slack-sdk": ["slack_sdk.web.async_client"], "aiohttp": ["aiohttp"],
    }, []),
    "feishu": ("feishu", {
        "lark-oapi": ["lark_oapi", "lark_oapi.ws", "lark_oapi.api.im.v1"],
        "aiohttp": ["aiohttp.web"], "websockets": ["websockets"],
    }, ["aiohttp", "websockets"]),
    "dingtalk": ("dingtalk", {
        "dingtalk-stream": ["dingtalk_stream", "dingtalk_stream.frames"],
        "httpx": ["httpx"],
    }, ["httpx"]),
    "wecom": ("messaging", {"aiohttp": ["aiohttp"], "httpx": ["httpx"]}, ["aiohttp", "httpx"]),
    # Only bind-task decryption needs AESGCM. The QR preflight checks that
    # separately. A manual QQ text connection needs only the HTTP clients.
    "qqbot": ("messaging", {"aiohttp": ["aiohttp"], "httpx": ["httpx"]}, ["aiohttp", "httpx"]),
    "wecom_callback": ("wecom", {
        "defusedxml": ["defusedxml.ElementTree"], "aiohttp": ["aiohttp.web"],
        "httpx": ["httpx"], "cryptography": ["cryptography.hazmat.primitives.ciphers"],
    }, ["aiohttp", "httpx", "cryptography"]),
    "weixin": ("messaging", {
        "aiohttp": ["aiohttp"], "cryptography": ["cryptography.hazmat.primitives.ciphers"],
    }, ["aiohttp", "cryptography"]),
}
PLATFORMS["wechat"] = PLATFORMS["weixin"]


def validate_home(user_data, home, configured_home=None):
    user_data = Path(os.path.abspath(user_data))
    home = Path(os.path.abspath(home))
    valid_name = home.name in {"oria-core", "engine", "hermes"} or re.fullmatch(r"(?:oria-core|hermes)-recovered-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", home.name)
    explicit = bool(configured_home and Path(configured_home).is_absolute()
                    and home == Path(os.path.abspath(configured_home)))
    if (user_data == user_data.parent or home == home.parent or home == user_data
            or home in user_data.parents or (not explicit and (home.parent != user_data or not valid_name))):
        raise ValueError("UNSAFE_PATH")
    user_data.mkdir(parents=True, exist_ok=True, mode=0o700)
    if home.is_symlink() or (home.exists() and not home.is_dir()):
        raise ValueError("UNSAFE_PATH")
    home.mkdir(exist_ok=True, mode=0o700)
    return home


def checked_directory(directory):
    if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
        raise ValueError("UNSAFE_PATH")
    return directory


def module_present(name):
    # util.find_spec("pkg.child") imports pkg. Walk package search paths so
    # even a nested adapter check never executes an SDK initializer.
    parts = name.split(".")
    spec = importlib.util.find_spec(parts[0])
    for child in parts[1:]:
        if spec is None or spec.submodule_search_locations is None:
            return False
        # Resolve each child relative to its parent's locations. A dotted
        # namespace name (e.g. discord.ext) requires an imported parent.
        spec = importlib.machinery.PathFinder.find_spec(child, spec.submodule_search_locations)
    return spec is not None


def probe(platform_ids, extras, *, metadata_only=False):
    checked_directory(extras)
    # -I ignores inherited PYTHONPATH; this is the only overlay we insert.
    sys.path.insert(0, str(extras))
    # Each inventory request starts a fresh isolated interpreter with a new
    # overlay path. Invalidating global caches would load importlib.metadata.
    if not metadata_only:
        importlib.invalidate_caches()
    result = {}
    with open(os.devnull, "w") as sink:
        # Redirect OS descriptors too: native extensions can bypass Python's
        # stdout/stderr objects. SDK diagnostics must not leak or fill buffers.
        saved_stdout, saved_stderr = os.dup(1), os.dup(2)
        try:
            os.dup2(sink.fileno(), 1)
            os.dup2(sink.fileno(), 2)
            with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                for platform_id in platform_ids:
                    config = PLATFORMS.get(platform_id)
                    if config is None:
                        result[platform_id] = {"ready": True, "missingPackages": [], "extraName": None}
                        continue
                    extra, packages, _ = config
                    missing = []
                    for distribution, modules in packages.items():
                        try:
                            if metadata_only:
                                if not all(module_present(module) for module in modules):
                                    missing.append(distribution)
                            else:
                                for module in modules:
                                    importlib.import_module(module)
                        except BaseException:
                            # SDKs can fail with RuntimeError/AttributeError/native load
                            # errors, not just ModuleNotFoundError. Never return details.
                            missing.append(distribution)
                    result[platform_id] = {"ready": not missing, "missingPackages": missing, "extraName": extra}
        finally:
            os.dup2(saved_stdout, 1)
            os.dup2(saved_stderr, 2)
            os.close(saved_stdout)
            os.close(saved_stderr)
    return result


def marker_matches(marker, environment, extras=("",)):
    return not marker or any(Marker(marker).evaluate({**environment, "extra": extra}) for extra in extras)


def build_requirements(source_root, platform_id, environment=None):
    """Resolve only allowlisted extras through the committed uv graph, fail closed."""
    if platform_id not in PLATFORMS:
        raise ValueError("UNSUPPORTED_PLATFORM")
    environment = environment or default_environment()
    with open(Path(source_root) / "pyproject.toml", "rb") as handle:
        project = tomllib.load(handle)["project"]
    with open(Path(source_root) / "uv.lock", "rb") as handle:
        lock = tomllib.load(handle)
    packages = lock["package"]
    roots = [package for package in packages if canonicalize_name(package["name"]) == "oria-core"]
    if len(roots) != 1:
        raise ValueError("INVALID_LOCK")
    root = roots[0]
    index = {}
    for package in packages:
        index.setdefault(canonicalize_name(package["name"]), []).append(package)
    extra, _, supplemental = PLATFORMS[platform_id]
    # WeCom/Weixin/QQ use the messaging transport, without installing unrelated
    # Telegram/Discord SDKs. Every root still comes from a project declaration.
    selected_extra = None if platform_id in ("wecom", "weixin", "wechat", "qqbot") else extra
    requirements = []
    if selected_extra:
        requirements.extend(project.get("optional-dependencies", {}).get(selected_extra, []))
        if platform_id == "dingtalk":
            # Advanced AI Cards are optional; text readiness only needs Stream.
            requirements = [value for value in requirements if canonicalize_name(Requirement(value).name) == "dingtalk-stream"]
        if not requirements:
            raise ValueError("INVALID_LOCK")
    declared = project.get("dependencies", []) + project.get("optional-dependencies", {}).get("messaging", [])
    for name in supplemental:
        matches = [value for value in declared if canonicalize_name(Requirement(value).name) == canonicalize_name(name)]
        matches = [value for value in matches if marker_matches(str(Requirement(value).marker or ""), environment)]
        if not matches:
            raise ValueError("INVALID_LOCK")
        requirements.append(matches[0])
    root_edges = list(root.get("dependencies", []))
    for values in root.get("optional-dependencies", {}).values():
        root_edges.extend(values)
    pending = []
    for value in requirements:
        requirement = Requirement(value)
        if not marker_matches(str(requirement.marker or ""), environment):
            continue
        if requirement.url:
            raise ValueError("UNSUPPORTED_SOURCE")
        edges = [edge for edge in root_edges if canonicalize_name(edge["name"]) == canonicalize_name(requirement.name)
                 and marker_matches(edge.get("marker"), environment)]
        if not edges:
            raise ValueError("INVALID_LOCK")
        edge = dict(edges[0])
        # Discord voice is optional and its davey wheel is unavailable on
        # Windows ARM64. The text adapter imports only discord/commands.
        edge["extra"] = [] if platform_id == "discord" else sorted(requirement.extras)
        pending.append((edge, requirement.specifier))
    resolved = {}
    visited = set()
    while pending:
        edge, specifier = pending.pop()
        if not marker_matches(edge.get("marker"), environment):
            continue
        name = canonicalize_name(edge["name"])
        candidates = [package for package in index.get(name, [])
                      if (not edge.get("version") or package["version"] == edge["version"])
                      and (not edge.get("source") or package["source"] == edge["source"])
                      and (not package.get("resolution-markers") or any(marker_matches(marker, environment) for marker in package["resolution-markers"]))]
        if len(candidates) != 1:
            raise ValueError("AMBIGUOUS_LOCK")
        package = candidates[0]
        version = package["version"]
        if specifier and Version(version) not in specifier:
            raise ValueError("STALE_LOCK")
        if name in resolved and resolved[name]["version"] != version:
            raise ValueError("CONFLICTING_LOCK")
        resolved[name] = package
        extras = tuple(sorted(edge.get("extra", [])))
        key = (name, version, extras)
        if key in visited:
            continue
        visited.add(key)
        for dependency in package.get("dependencies", []):
            if marker_matches(dependency.get("marker"), environment, extras or ("",)):
                pending.append((dependency, None))
        for optional in extras:
            if optional not in package.get("optional-dependencies", {}):
                raise ValueError("INVALID_LOCK_EXTRA")
            for dependency in package["optional-dependencies"][optional]:
                if marker_matches(dependency.get("marker"), environment, (optional,)):
                    pending.append((dependency, None))
    lines = []
    for name, package in sorted(resolved.items()):
        if package.get("source") != {"registry": "https://pypi.org/simple"}:
            raise ValueError("UNSUPPORTED_SOURCE")
        version = package["version"]
        if not re.fullmatch(r"[A-Za-z0-9_.+!-]+", version):
            raise ValueError("INVALID_LOCK")
        hashes = sorted({wheel.get("hash", "") for wheel in package.get("wheels", [])})
        if not hashes or any(not re.fullmatch(r"sha256:[0-9a-f]{64}", value) for value in hashes):
            raise ValueError("MISSING_WHEEL_HASH")
        lines.append(f"{name}=={version} " + " ".join("--hash=" + value for value in hashes))
    if not lines:
        raise ValueError("EMPTY_LOCK")
    return "\n".join(lines) + "\n"


def omit_satisfied_direct(requirements, platform_id, status):
    """Reuse only importable direct SDKs with exactly the reviewed lock version.

    Keep all transitive lines: they remain fully pinned and hashed even when
    their parent SDK is supplied by the immutable bundled site-packages.
    """
    direct = {canonicalize_name(name) for name in PLATFORMS[platform_id][1]}
    missing = {canonicalize_name(name) for name in status["missingPackages"]}
    retained = []
    for line in requirements.splitlines():
        name, version = line.split(" ", 1)[0].split("==", 1)
        if name in direct and name not in missing:
            try:
                if importlib.metadata.version(name) == version:
                    continue
            except Exception:
                # Missing or malformed distribution metadata must never turn
                # an unverifiable package into a satisfied dependency.
                pass
        retained.append(line)
    return "\n".join(retained) + ("\n" if retained else "")


@contextlib.contextmanager
def installation_lock(home):
    lock = home / ".runtime-extras.lock"
    if lock.is_symlink():
        raise ValueError("UNSAFE_PATH")
    flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(lock, flags, 0o600)
    try:
        info = os.fstat(descriptor)
        if info.st_nlink != 1:
            raise ValueError("UNSAFE_PATH")
        end = time.monotonic() + 480
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    os.lseek(descriptor, 0, os.SEEK_SET)
                    msvcrt.locking(descriptor, msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() >= end:
                    raise TimeoutError("LOCK_BUSY")
                time.sleep(0.1)
        # Windows range locks can extend beyond EOF. Initialize only after
        # acquiring our byte: writing first can fail outside the retry loop
        # while another process owns that range.
        os.lseek(descriptor, 0, os.SEEK_SET)
        os.write(descriptor, b"0")
        yield
    finally:
        # Closing releases the lock even on helper failure; never unlink a lock
        # inode while another process might already have it open.
        os.close(descriptor)


def check_tree(directory):
    checked_directory(directory)
    if not directory.exists():
        return
    for parent, directories, files in os.walk(directory, followlinks=False):
        for name in directories + files:
            entry = Path(parent) / name
            info = entry.lstat()
            if entry.is_symlink() or (entry.is_file() and info.st_nlink != 1) or (not entry.is_dir() and not entry.is_file()):
                raise ValueError("UNSAFE_PATH")


def run_pip(staging, requirements):
    environment = {key: value for key, value in os.environ.items() if not key.upper().startswith(("PIP_", "PYTHON"))}
    environment["PIP_CONFIG_FILE"] = os.devnull
    subprocess.run([
        sys.executable, "-I", "-B", "-m", "pip", "--isolated", "--disable-pip-version-check",
        "install", "--index-url", "https://pypi.org/simple", "--no-cache-dir", "--no-input",
        "--no-deps", "--require-hashes", "--only-binary=:all:", "--upgrade",
        "--target", str(staging), "--requirement", str(requirements),
    ], env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
       stderr=subprocess.DEVNULL, check=True, timeout=480)


def validate_staging(platform_id, staging):
    # A fresh interpreter is essential: this process may have cached old SDKs.
    environment = {key: value for key, value in os.environ.items() if not key.upper().startswith("PYTHON")}
    completed = subprocess.run([sys.executable, "-I", "-B", __file__],
        input=json.dumps({"operation": "validate", "platformIds": [platform_id], "extras": str(staging)}),
        text=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=environment,
        check=True, timeout=45)
    result = json.loads(completed.stdout)
    if not result[platform_id]["ready"]:
        raise ValueError("SDK_VALIDATION_FAILED")
    return result


def install(source_root, home, platform_id):
    if platform_id not in PLATFORMS:
        raise ValueError("UNSUPPORTED_PLATFORM")
    target = checked_directory(home / "runtime-extras")
    previous = checked_directory(home / ".runtime-extras.previous")
    with installation_lock(home):
        # Recover an interrupted publish before a new install. A successful
        # publish may leave only the obsolete backup, which can be removed.
        if previous.exists():
            check_tree(previous)
            if not target.exists():
                previous.rename(target)
            else:
                shutil.rmtree(previous)
        check_tree(target)
        initial = probe([platform_id], target)
        if initial[platform_id]["ready"]:
            return initial
        locked = build_requirements(source_root, platform_id)
        locked = omit_satisfied_direct(locked, platform_id, initial[platform_id])
        staging = Path(tempfile.mkdtemp(prefix=".runtime-extras-stage-", dir=home))
        try:
            if target.exists():
                shutil.copytree(target, staging, dirs_exist_ok=True, symlinks=False)
            # Kept outside the overlay so it cannot shadow a Python module.
            with tempfile.TemporaryDirectory(prefix=".runtime-extras-plan-", dir=home) as plan:
                requirements = Path(plan) / "requirements.txt"
                requirements.write_text(locked, encoding="utf-8")
                run_pip(staging, requirements)
            check_tree(staging)
            result = validate_staging(platform_id, staging)
            if target.exists():
                target.rename(previous)
            try:
                staging.rename(target)
            except BaseException:
                if previous.exists() and not target.exists():
                    previous.rename(target)
                raise
            if previous.exists():
                # Publishing has succeeded; cleanup failure must not turn a
                # working install into a reported failure.
                shutil.rmtree(previous, ignore_errors=True)
            return result
        finally:
            shutil.rmtree(staging, ignore_errors=True)


def main():
    request = json.load(sys.stdin)
    operation = request.get("operation")
    ids = request.get("platformIds", [])
    if not isinstance(ids, list) or any(not isinstance(value, str) for value in ids) or len(ids) > 128:
        raise ValueError("INVALID_REQUEST")
    if operation == "validate":
        result = probe(ids, Path(request["extras"]))
    else:
        home = validate_home(request["userDataPath"], request["home"], request.get("configuredHome"))
        if operation == "detect":
            result = probe(ids, home / "runtime-extras", metadata_only=True)
        elif operation == "install" and len(ids) == 1:
            result = install(request["sourceRoot"], home, ids[0])
        else:
            raise ValueError("INVALID_REQUEST")
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except BaseException:
        # Static diagnostics only. Never emit paths, network credentials, SDK
        # exception messages, pip output, or inherited environment values.
        print('{"error":"SDK_OPERATION_FAILED"}')
        sys.exit(1)

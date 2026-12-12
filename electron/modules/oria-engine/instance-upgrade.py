
# Embedded after history-import.py: reuse its audited snapshot/probe/fsync primitives.
def upgrade_json(file, value):
    temporary = file.with_name(file.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as output:
            json.dump(value, output)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, file)
        fsync_directory(file.parent)
    except Exception:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def upgrade_copy(source, destination):
    """Offline full instance copy, excluding transient process state, DB sidecars
    and the top-level backup metadata (which only ever lives under oria-core-backups).

    logs/ is excluded except for the crash-forensics file
    logs/runtime-forensics.jsonl, which is copied when it is a regular file
    under a real (non-symlink) logs/ directory. Symlinks are never followed.
    Destination logs/ is 0700 and the file is 0600 (private_dir / file_digest).
    """
    private_dir(destination)
    total = 0
    count = 0
    def copy_forensics(src_logs, dst_logs):
        # Open logs/ with O_NOFOLLOW|O_DIRECTORY and copy the forensics file
        # relative to that fd, so a same-name symlink planted after the
        # initial check cannot redirect the read (F-7).
        nonlocal total, count
        if os.name == 'nt':
            info = src_logs.lstat()
            if windows_reparse(info) or not stat.S_ISDIR(info.st_mode):
                return
            with windows_locked_directories(src_logs):
                source_file = src_logs / 'runtime-forensics.jsonl'
                try:
                    info = source_file.lstat()
                except FileNotFoundError:
                    return
                if windows_reparse(info) or not stat.S_ISREG(info.st_mode):
                    return
                version = regular_file(source_file)
                count += 1
                total += info.st_size
                if count > 100000 or total > 10 * 1024**3:
                    raise HistoryImportError('SIZE_LIMIT', 'Instance copy exceeds limit.')
                private_dir(dst_logs)
                dest = dst_logs / source_file.name
                digest = file_digest(source_file, dest)
                if regular_file(source_file) != version or file_digest(source_file) != digest:
                    raise HistoryImportError('SOURCE_BUSY', 'Instance changed while copying.')
                fsync_file(dest)
                fsync_directory(dst_logs)
            return
        supported = getattr(os, 'supports_dir_fd', ())
        if (os.open not in supported or os.lstat not in supported
                or not getattr(os, 'O_NOFOLLOW', 0)
                or not getattr(os, 'O_DIRECTORY', 0)):
            return  # Fail closed: never fall back to a path-based copy.
        flags = (os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
                 | getattr(os, 'O_CLOEXEC', 0))
        try:
            logs_fd = os.open(src_logs, flags)
        except OSError:
            return  # symlink, missing, or special: never follow
        try:
            opened = os.fstat(logs_fd)
            if not stat.S_ISDIR(opened.st_mode):
                return
            try:
                info = os.lstat('runtime-forensics.jsonl', dir_fd=logs_fd)
            except OSError:
                return
            if not stat.S_ISREG(info.st_mode):
                return  # symlink or special: never follow
            count += 1
            if count > 100000:
                raise HistoryImportError('SIZE_LIMIT', 'Too many instance files.')
            total += info.st_size
            if total > 10 * 1024**3:
                raise HistoryImportError('SIZE_LIMIT', 'Instance copy exceeds limit.')
            private_dir(dst_logs)
            src_flags = (os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
                         | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_CLOEXEC', 0))
            src_fd = os.open('runtime-forensics.jsonl', src_flags, dir_fd=logs_fd)
            try:
                current = os.fstat(src_fd)
                if (not stat.S_ISREG(current.st_mode) or current.st_nlink != 1
                        or (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns, current.st_ctime_ns)
                        != (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)):
                    raise HistoryImportError('SOURCE_BUSY', 'Instance changed while copying.')
                dest = dst_logs / 'runtime-forensics.jsonl'
                out_fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                try:
                    os.chmod(dest, 0o600)
                    digest = hashlib.sha256()
                    while True:
                        chunk = os.read(src_fd, 1024 * 1024)
                        if not chunk:
                            break
                        check_cancelled()
                        digest.update(chunk)
                        view = memoryview(chunk)
                        while view:
                            written = os.write(out_fd, view)
                            if written <= 0:
                                raise HistoryImportError('UNSAFE_PATH', '取证文件无法完整写入。')
                            view = view[written:]
                    os.fsync(out_fd)
                finally:
                    os.close(out_fd)
                again = os.fstat(src_fd)
                if (again.st_dev, again.st_ino, again.st_size, again.st_mtime_ns, again.st_ctime_ns) != (
                        info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns):
                    raise HistoryImportError('SOURCE_BUSY', 'Instance changed while copying.')
            finally:
                os.close(src_fd)
            now = os.fstat(logs_fd)
            if (now.st_dev, now.st_ino) != (opened.st_dev, opened.st_ino):
                raise HistoryImportError('SOURCE_BUSY', 'Instance changed while copying.')
            fsync_directory(dst_logs)
        finally:
            os.close(logs_fd)
    def copy_tree(src, dst, depth=0):
        nonlocal total, count
        if depth > 64:
            raise HistoryImportError('SIZE_LIMIT', 'Instance tree too deep.')
        for entry in sorted(src.iterdir()):
            if src == source and entry.name in ('state.db', 'state.db-wal', 'state.db-shm',
                    'state.db-journal', 'cache', 'browser-profile', 'tools', 'installs',
                    'gateway.pid', 'gateway.lock', 'gateway_state.json', '.newcc-backup.json'):
                continue
            if src == source and entry.name == 'logs':
                copy_forensics(entry, dst / 'logs')
                continue
            count += 1
            if count > 100000:
                raise HistoryImportError('SIZE_LIMIT', 'Too many instance files.')
            info = entry.lstat()
            target = dst / entry.name
            if windows_reparse(info):
                raise HistoryImportError('UNSAFE_PATH', 'Backup contents must not contain Windows reparse points.')
            if stat.S_ISDIR(info.st_mode):
                private_dir(target)
                copy_tree(entry, target, depth + 1)
            else:
                if entry.name == 'state.db' and src != source:
                    raise HistoryImportError('UNSUPPORTED_SCHEMA', '命名 profile 数据库尚不支持自动升级，请保留数据并离线检查。')
                regular_file(entry)
                total += info.st_size
                if total > 10 * 1024**3:
                    raise HistoryImportError('SIZE_LIMIT', 'Instance copy exceeds limit.')
                digest = file_digest(entry, target)
                if regular_file(entry) != (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns) or file_digest(entry) != digest:
                    raise HistoryImportError('SOURCE_BUSY', 'Instance changed while copying.')
                fsync_file(target)
        fsync_directory(dst)
    copy_tree(source, destination)


def _is_gateway_socket_in_root(root, entry):
    if entry == root / 'gateway.sock':
        return True
    if entry.parent == root / 'state':
        pid = entry.name.removeprefix('gateway.loop-tick.').removesuffix('.sock')
        return (
            entry.name == f'gateway.loop-tick.{pid}.sock'
            and bool(pid)
            and pid.isascii()
            and pid.isdigit()
        )
    return False


def upgrade_accounted_file(home, entry):
    # The standard Gateway may retain its control socket and shutdown-watchdog
    # loop-tick socket across desktop restarts (while WAL/SHM sidecars are open).
    # Account for other entries strictly, including a symlink at these paths.
    # Snapshot copies still reject sockets during a real upgrade.
    home_path = Path(home)
    entry_path = Path(entry)
    allowed_socket = _is_gateway_socket_in_root(home_path, entry_path)
    if not allowed_socket:
        try:
            rel = entry_path.relative_to(home_path / 'profiles')
            if len(rel.parts) >= 2 and rel.parts[0] not in ('', '.', '..'):
                allowed_socket = _is_gateway_socket_in_root(
                    home_path / 'profiles' / rel.parts[0], entry_path
                )
        except ValueError:
            allowed_socket = False
    if allowed_socket:
        try:
            if stat.S_ISSOCK(entry_path.lstat().st_mode):
                return None
        except FileNotFoundError:
            return None
    return regular_file(entry)


def upgrade_size(home):
    home_path = Path(home)
    total = 0
    for root, dirs, files in os.walk(home, followlinks=False):
        if Path(root) == home_path:
            for skipped in ('browser-profile', 'cache', 'tools', 'installs'):
                if skipped in dirs:
                    dirs.remove(skipped)
        for name in dirs:
            safe_directory(Path(root) / name)
        for name in files:
            info = upgrade_accounted_file(home, Path(root) / name)
            if info:
                total += info[2]
    return total


def tree_bytes(path):
    """lstat-only byte accounting. Symlinks and special files count their own
    st_size and are never followed; directory inode overhead is not counted."""
    total = 0
    stack = [os.fspath(path)]
    while stack:
        current = stack.pop()
        try:
            info = os.lstat(current)
        except OSError:
            continue
        if stat.S_ISDIR(info.st_mode) and not windows_reparse(info):
            try:
                names = os.listdir(current)
            except OSError:
                continue
            for name in names:
                stack.append(os.path.join(current, name))
        else:
            total += info.st_size
    return total


def backup_total_bytes(backups):
    total = 0
    for entry in backups.iterdir():
        total += tree_bytes(entry)
    return total


def plan_backup_pruning(entries, cap, incoming, fixed_bytes=0):
    """Pure planner for oria-core-backups/ pruning. Returns deletion ids, oldest first.

    entries: dicts with id/createdAt/pinned/bytes, one per upgrade-* snapshot.
    fixed_bytes: bytes under oria-core-backups/ this policy never deletes (stage 2
    activation backups and other stray entries).
    incoming: bytes of the snapshot about to be created (0 once it exists).
    Step 1 applies the existing count retention first: keep the two latest
    snapshots, the earliest baseline and every pinned snapshot; delete the rest.
    Step 2 then deletes remaining non-pinned snapshots that are neither the
    newest nor the earliest baseline, oldest first, stopping as soon as
    fixed_bytes + survivors + incoming fits under the cap.
    The newest snapshot, the earliest baseline and pinned snapshots are never
    planned for deletion.
    """
    ordered = sorted(entries, key=lambda item: (item['createdAt'], item['id']))
    plan = []
    if ordered:
        newest_id = ordered[-1]['id']
        earliest_id = ordered[0]['id']
        keep = {item['id'] for item in ordered[-2:]}
        keep.add(earliest_id)
        plan = [item['id'] for item in ordered
                if item['id'] not in keep and not item.get('pinned')]
    by_id = {item['id']: item for item in ordered}
    remaining = fixed_bytes + incoming + sum(item['bytes'] for item in ordered)
    for backup_id in plan:
        remaining -= by_id[backup_id]['bytes']
    if remaining > cap:
        planned = set(plan)
        candidates = [item for item in ordered
                      if item['id'] not in planned
                      and not item.get('pinned')
                      and item['id'] != newest_id and item['id'] != earliest_id]
        for item in candidates:  # Already oldest first.
            plan.append(item['id'])
            remaining -= item['bytes']
            if remaining <= cap:
                break
    plan.sort(key=lambda backup_id: (by_id[backup_id]['createdAt'], backup_id))
    return plan


def pruning_supported():
    """Fail closed: deletion is an fd-anchored walk, so it needs fd-relative
    open/lstat/unlink/rmdir and fd scandir. Without them never delete anything
    (keeping extra backups is always safe)."""
    supported = getattr(os, 'supports_dir_fd', ())
    return (os.open in supported and os.lstat in supported
            and os.unlink in supported and os.rmdir in supported
            and os.scandir in getattr(os, 'supports_fd', ()))


@contextmanager
def backup_root(backups):
    """Open oria-core-backups/ once and anchor pruning to that exact directory.

    The fd is kept for the whole pruning duration so a parent-directory swap
    (rename + symlink to an outside tree) can never redirect a deletion.
    """
    flags = os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0)
    try:
        fd = os.open(backups, flags)
    except OSError:
        raise HistoryImportError('UNSAFE_PATH', '备份目录无法安全打开，未删除任何备份。') from None
    try:
        opened = os.fstat(fd)
        listed = os.lstat(backups)
        if (opened.st_dev, opened.st_ino) != (listed.st_dev, listed.st_ino):
            raise HistoryImportError('UNSAFE_PATH', '备份目录在校验期间被替换，未删除任何备份。')
        yield fd, (opened.st_dev, opened.st_ino)
    finally:
        os.close(fd)


@contextmanager
def windows_upgrade_backup_root(backups):
    with windows_locked_directories(backups):
        yield None, None


def metadata_bytes_bound(previous_record, manifest_paths):
    """Proven upper bound for the generated .newcc-backup.json.

    Fixed header allowance covers formatVersion/id/createdAt/schema/pinned/
    files framing and separators; identity is measured exactly via json.dumps
    (same output as json.dump). Per manifest entry the worst-case JSON escape
    is 12 chars per path char (astral chars expand \\uXXXX\\uXXXX) plus quotes,
    ': ', the 64-hex digest with quotes and a ', ' separator: 12*len + 80.
    """
    return 256 + len(json.dumps(previous_record)) + sum(12 * len(name) + 80 for name in manifest_paths)


def upgrade_incoming_bound(home, previous_record):
    """Upper bound for the backup upgrade_copy(home) will produce.

    Counts home's regular files with upgrade_size semantics (cache/ and other
    logs/ files are counted although the copy excludes them: conservative;
    logs/runtime-forensics.jsonl is actually copied and is also counted) plus
    the bound for
    the generated metadata manifest. The recovered state.db only recombines
    bytes already counted here (state.db + WAL + journal), so no extra DB
    slack is needed.
    """
    home_path = Path(home)
    total = 0
    names = ['state.db']
    for root, dirs, files in os.walk(home, followlinks=False):
        if Path(root) == home_path:
            for skipped in ('browser-profile', 'cache', 'tools', 'installs'):
                if skipped in dirs:
                    dirs.remove(skipped)
        for name in dirs:
            safe_directory(Path(root) / name)
        for name in files:
            info = upgrade_accounted_file(home, Path(root) / name)
            if info:
                total += info[2]
                names.append(os.path.relpath(os.path.join(root, name), home))
    return total + metadata_bytes_bound(previous_record, names)


def _remove_tree_fd(fd):
    """Delete everything inside the directory referenced by fd.

    Entries are removed with dir_fd operations anchored to fd; directory
    children are opened O_NOFOLLOW and fstat-verified against their lstat
    identity before recursion. Inner symlinks are unlinked, never followed.
    Any error propagates; the caller keeps the remainder.
    """
    for child in [entry.name for entry in os.scandir(fd)]:
        info = os.lstat(child, dir_fd=fd)  # lstat never follows symlinks
        if stat.S_ISDIR(info.st_mode):
            child_fd = os.open(child,
                               os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0)
                               | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0),
                               dir_fd=fd)
            try:
                opened = os.fstat(child_fd)
                if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                    raise OSError('subdirectory replaced during deletion')
                _remove_tree_fd(child_fd)
            finally:
                os.close(child_fd)
            os.rmdir(child, dir_fd=fd)
        else:
            os.unlink(child, dir_fd=fd)


def windows_delete_backup(backups, backup_id, expected_identity):
    """Preflight and hold the snapshot tree before marking entries for deletion."""
    import ctypes
    import msvcrt
    from ctypes import wintypes

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    mark = kernel.SetFileInformationByHandle
    mark.argtypes = (wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD)
    mark.restype = wintypes.BOOL
    delete = ctypes.c_ubyte(1)
    snapshot_dir = backups / ('upgrade-' + backup_id)
    metadata = snapshot_dir / '.newcc-backup.json'
    postorder = []
    count = 0

    with ExitStack() as held:
        def prepare(entry, directory, depth):
            nonlocal count
            count += 1
            if count > 100001 or depth > 64:
                raise HistoryImportError('SIZE_LIMIT', 'Backup tree exceeds the removal limit.')
            handle, close = windows_open_maintenance_handle(entry, directory, delete=True)
            release = held.enter_context(ExitStack())
            release.callback(close, handle)
            info = entry.lstat()
            if not directory and (info.st_nlink != 1
                    or info.st_file_attributes & stat.FILE_ATTRIBUTE_READONLY):
                raise HistoryImportError('UNSAFE_PATH', 'Backup file cannot be removed safely.')
            if entry == metadata:
                fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
                release.pop_all()
                release.callback(os.close, fd)
                with os.fdopen(fd, 'rb', closefd=False) as stream:
                    protection = json.load(stream)
                if (not isinstance(protection, dict) or protection.get('formatVersion') != 1
                        or protection.get('id') != backup_id or protection.get('pinned') is not False):
                    raise HistoryImportError('UNSAFE_PATH', 'Backup protection changed.')
            if entry == snapshot_dir and (info.st_dev, info.st_ino) != expected_identity:
                raise HistoryImportError('UNSAFE_PATH', 'Backup directory was replaced.')
            if directory:
                for child in entry.iterdir():
                    child_info = child.lstat()
                    if windows_reparse(child_info) or not (
                            stat.S_ISDIR(child_info.st_mode) or stat.S_ISREG(child_info.st_mode)):
                        raise HistoryImportError('UNSAFE_PATH', 'Backup contains a special entry.')
                    if child == metadata and not stat.S_ISREG(child_info.st_mode):
                        raise HistoryImportError('UNSAFE_PATH', 'Backup metadata is not a regular file.')
                    prepare(child, stat.S_ISDIR(child_info.st_mode), depth + 1)
            postorder.append((entry, handle, release))

        try:
            if regular_file(metadata) is None:
                return False
            prepare(snapshot_dir, True, 0)
            if not any(entry == metadata for entry, _, _ in postorder):
                return False
            # Close each marked handle before marking its parent, which needs
            # to be empty. All unprocessed identities are still held.
            for _, handle, release in postorder:
                if not mark(handle, 4, ctypes.byref(delete), ctypes.sizeof(delete)):
                    return False
                release.close()
        except (OSError, ValueError, HistoryImportError):
            return False
    return not os.path.lexists(snapshot_dir)


def delete_backup(root_fd, root_identity, backup_id, expected_identity):
    """Guarded deletion bound to the validated snapshot inode, never the name.

    The snapshot is opened O_NOFOLLOW under the anchored backup-root fd, its
    identity must match the planned (st_dev, st_ino), and protection metadata
    is re-read through that fd before anything is deleted. Contents are then
    removed through the same open fd (fd-relative walk; inner symlinks are
    unlinked, never followed), so a same-name replacement planted after the
    metadata check is a different inode and is never touched. The final
    removal is a by-name rmdir after a matching lstat, then confirmed by
    re-resolving the name under the anchored parent fd, a parent-dir
    identity scan, and comparing the still-open snapshot fd's parent
    ("..") to root_identity — never by st_nlink, whose semantics differ
    per platform. True only when the name is gone, no parent entry still
    links the validated inode, and the snapshot's parent is still this
    root. Failure to resolve or fstat ".." is treated as failure. If
    a same-name empty replacement is rmdir'd in the remaining lstat/rmdir
    window, a parked original still in this parent is found by the scan
    and this returns False; an original renamed out of this parent is
    detected by the ".." identity check and also returns False (the empty
    replacement may already be gone — residual same-uid race, no data
    loss). Scan-entry stat errors fail closed. Any mismatch or error
    skips (keeps). Failures are tolerated by callers.

    Pinning decisions are synchronized by the maintenance lock: flipping
    pinned must happen under that lock (PR-6 UI must take it), so a
    cooperating pinner cannot race the metadata check.
    """
    if not pruning_supported() or not expected_identity:
        return False
    if type(backup_id) is not str:
        return False
    try:
        canonical = str(uuid.UUID(backup_id)) == backup_id
    except ValueError:
        return False
    if not canonical:
        return False
    name = 'upgrade-' + backup_id
    flags = os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0) | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0)
    snap_fd = -1
    try:
        root_now = os.fstat(root_fd)
        if (root_now.st_dev, root_now.st_ino) != root_identity:
            return False
        info = os.lstat(name, dir_fd=root_fd)  # lstat never follows symlinks
        if not stat.S_ISDIR(info.st_mode):
            return False
        if (info.st_dev, info.st_ino) != expected_identity:
            return False
        snap_fd = os.open(name, flags, dir_fd=root_fd)
        opened = os.fstat(snap_fd)
        if (opened.st_dev, opened.st_ino) != expected_identity:
            return False
        # Re-read protection metadata from the snapshot itself: a replacement
        # that flipped pinned or changed the id must never be deleted.
        meta_fd = os.open('.newcc-backup.json',
                          os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0),
                          dir_fd=snap_fd)
        with os.fdopen(meta_fd, 'rb') as handle:
            data = json.loads(handle.read())
        if not isinstance(data, dict) or data.get('id') != backup_id or data.get('pinned'):
            return False
        # Delete the validated inode's contents through that same fd.
        _remove_tree_fd(snap_fd)
        now = os.lstat(name, dir_fd=root_fd)
        if (now.st_dev, now.st_ino) != expected_identity:
            # The name no longer links the validated inode: leave whatever is
            # there untouched (only the moved original inode was emptied).
            return False
        # rmdir is still by name (Linux cannot rmdir an inode via
        # /proc/self/fd or unlinkat(AT_EMPTY_PATH|AT_REMOVEDIR) — both fail).
        # Success must NOT be confirmed via st_nlink of the still-open
        # snapshot fd: nlink semantics differ by platform — Linux typically
        # drops nlink to 0 on the open fd once the inode is unlinked, while
        # APFS/darwin keeps st_nlink == 2 for the open directory fd both
        # before and after rmdir, so a real delete would look like a
        # failure there. Instead re-resolve the name under the anchored
        # parent dir_fd; when the name is gone, scan the parent for the
        # validated inode and compare the still-open snapshot fd's parent
        # ("..") to root_identity so a rename out of this directory cannot
        # be reported as success.
        os.rmdir(name, dir_fd=root_fd)
        try:
            leftover = os.lstat(name, dir_fd=root_fd)
        except FileNotFoundError:
            leftover = None
        if leftover is not None:
            # The name is still present: either it still links the
            # validated inode (rmdir hit something else) or a same-name
            # replacement appeared. Never touch the leftover.
            return False
        # The name is gone. A same-uid race may have rmdir'd a planted
        # empty replacement while the emptied original inode was parked
        # under another name in this parent; if any parent entry still IS
        # the validated inode, report failure (F-4). Stat errors fail
        # closed: skipping them could miss a parked original and report
        # success.
        with os.scandir(root_fd) as entries:
            for entry in entries:
                try:
                    info = entry.stat(follow_symlinks=False)
                except OSError:
                    return False
                if (info.st_dev, info.st_ino) == expected_identity:
                    return False
        # A rename out of this directory is invisible to the parent scan.
        # Open ".." through the still-open snapshot fd: a different parent
        # identity means the inode was moved and rmdir hit a replacement.
        # After a genuine rmdir, ".." still resolves to the original parent
        # on Linux (and is expected to on APFS) even when the directory is
        # unlinked; that plus a clean name and parent scan is success.
        # st_nlink is never a success condition. Genuine rmdir still
        # resolves ".." to this parent on Linux (and is expected to on
        # APFS). Any failure to resolve or fstat ".." is ambiguous —
        # including EACCES after a racer chmods a relocated original to
        # 000 — and must report failure, not success.
        parent_fd = -1
        try:
            parent_fd = os.open(
                '..',
                os.O_RDONLY
                | getattr(os, 'O_DIRECTORY', 0)
                | getattr(os, 'O_NOFOLLOW', 0)
                | getattr(os, 'O_CLOEXEC', 0),
                dir_fd=snap_fd,
            )
            parent = os.fstat(parent_fd)
            if (parent.st_dev, parent.st_ino) != root_identity:
                return False
        except OSError:
            return False
        finally:
            if parent_fd >= 0:
                try:
                    os.close(parent_fd)
                except OSError:
                    pass
    except (OSError, ValueError):
        return False
    finally:
        if snap_fd >= 0:
            try:
                os.close(snap_fd)
            except OSError:
                pass
    try:
        os.fsync(root_fd)
    except OSError:
        pass
    return True


def upgrade_available(backups):
    """Every upgrade-* snapshot with validated metadata, newest first.

    Stage 2 activation backups are never listed. Each entry carries its
    lstat-only on-disk size as 'bytes' (never persisted into the metadata).
    """
    available = []
    for entry in backups.iterdir():
        if not entry.name.startswith('upgrade-'):
            continue  # Stage 2 activation backups are never pruned by this policy.
        safe_directory(entry)
        metadata = entry / '.newcc-backup.json'
        if metadata.exists():
            regular_file(metadata)
            data = json.loads(metadata.read_text())
            if data.get('formatVersion') == 1 and data.get('id') == entry.name[8:]:
                data['bytes'] = tree_bytes(entry)
                available.append(data)
    available.sort(key=lambda item: item['createdAt'], reverse=True)
    return available



def _backup_entry_from_metadata(data, entry):
    """Return a listable backup dict, or None when the metadata shape is unusable."""
    if not isinstance(data, dict):
        return None
    if data.get('formatVersion') != 1 or data.get('id') != entry.name[8:]:
        return None
    created = data.get('createdAt')
    if not isinstance(created, (int, float)):
        return None
    schema = data.get('schema')
    pinned = data.get('pinned')
    if type(pinned) is not bool:
        return None
    item = {
        'formatVersion': 1,
        'id': data['id'],
        'createdAt': created,
        'schema': schema,
        'pinned': pinned,
        'bytes': tree_bytes(entry),
    }
    return item


def _backup_list_best_effort(backups):
    """Like upgrade_available, but skip unreadable or malformed siblings."""
    available = []
    try:
        entries = list(backups.iterdir())
    except OSError:
        return available
    for entry in entries:
        try:
            if not entry.name.startswith('upgrade-'):
                continue
            safe_directory(entry)
            metadata = entry / '.newcc-backup.json'
            if metadata.exists():
                regular_file(metadata)
                item = _backup_entry_from_metadata(json.loads(metadata.read_text()), entry)
                if item is not None:
                    available.append(item)
        except (OSError, ValueError, TypeError, HistoryImportError):
            continue
    available.sort(key=lambda item: item['createdAt'], reverse=True)
    return available


def pin_refresh_report(backups, written):
    """Build a pin result that matches on-disk state after a successful replace.

    A later dir fsync or sibling-list failure must not report "nothing changed".
    """
    try:
        available = upgrade_available(backups)
    except (OSError, ValueError, TypeError, AttributeError, KeyError, HistoryImportError):
        available = _backup_list_best_effort(backups)
    written_id = written.get('id')
    for item in available:
        if item.get('id') == written_id:
            item['pinned'] = written['pinned']
            break
    else:
        entry = {key: written[key] for key in ('id', 'createdAt', 'schema', 'pinned') if key in written}
        try:
            entry['bytes'] = tree_bytes(backups / ('upgrade-' + written_id))
        except (OSError, TypeError, HistoryImportError):
            pass
        available.append(entry)
        available.sort(key=lambda item: item.get('createdAt', 0), reverse=True)
    try:
        extra = {'backupBytes': backup_total_bytes(backups)}
    except (OSError, HistoryImportError):
        extra = {}
    return upgrade_report(available, **extra)


def windows_pin_backup(backups, name, backup_id, pinned):
    snapshot_dir = backups / name
    metadata = snapshot_dir / '.newcc-backup.json'
    if not os.path.lexists(snapshot_dir):
        raise HistoryImportError('SOURCE_MISSING', '没有找到备份。')
    with windows_locked_directories(snapshot_dir):
        expected = regular_file(metadata)
        if expected is None:
            raise HistoryImportError('SOURCE_MISSING', '没有找到备份。')
        with open_digest_source(metadata) as handle:
            info = os.fstat(handle.fileno())
            if (info.st_nlink != 1
                    or (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns) != expected[:4]):
                raise HistoryImportError('UNSAFE_PATH', '备份元数据在校验期间被替换。')
            try:
                data = json.load(handle)
            except ValueError:
                raise HistoryImportError('INVALID_DATABASE', '备份元数据无效。') from None
        if not isinstance(data, dict) or data.get('formatVersion') != 1 or data.get('id') != backup_id:
            raise HistoryImportError('INVALID_DATABASE', '备份元数据无效。')
        if regular_file(metadata) != expected:
            raise HistoryImportError('UNSAFE_PATH', '备份元数据在校验期间被替换。')
        data['pinned'] = pinned
        try:
            upgrade_json(metadata, data)
        except OSError:
            raise HistoryImportError('UNSAFE_PATH', '备份元数据无法安全写入。') from None
    return pin_refresh_report(backups, data)


def upgrade_pin(backups, request):
    """Flip only the pinned flag of one snapshot's metadata, atomically.

    On Windows, native handles hold the snapshot path in place. On POSIX,
    the backup root is opened once (O_NOFOLLOW +
    identity check), the snapshot must be a real directory named
    upgrade-<canonical id>, and the metadata is opened relative to the
    validated snapshot fd with O_NOFOLLOW. The rewrite is a temp file in the
    same snapshot dir (0600, fsync, rename, fsync dir); every other metadata
    field, including the files manifest, is preserved. No journal, no backup
    creation, no upgrade work. Requires the caller to hold the maintenance
    lock, so it cannot race delete_backup's metadata check.
    """
    import errno
    if not isinstance(request, dict) or type(request.get('id')) is not str \
            or type(request.get('pinned')) is not bool:
        raise HistoryImportError('INVALID_DATABASE', 'Invalid pin request.')
    backup_id = request['id']
    try:
        canonical = str(uuid.UUID(backup_id)) == backup_id
    except ValueError:
        canonical = False
    if not canonical:
        raise HistoryImportError('UNSAFE_PATH', 'Invalid backup ID.')
    name = 'upgrade-' + backup_id
    if os.name == 'nt':
        return windows_pin_backup(backups, name, backup_id, request['pinned'])
    dir_flags = (os.O_RDONLY | getattr(os, 'O_DIRECTORY', 0)
                 | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0))
    with backup_root(backups) as (root_fd, root_identity):
        try:
            info = os.lstat(name, dir_fd=root_fd)  # lstat never follows symlinks
        except OSError:
            raise HistoryImportError('SOURCE_MISSING', '没有找到备份。') from None
        if not stat.S_ISDIR(info.st_mode):
            raise HistoryImportError('UNSAFE_PATH', '备份快照不是安全目录。')
        snap_fd = os.open(name, dir_flags, dir_fd=root_fd)
        try:
            opened = os.fstat(snap_fd)
            if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                raise HistoryImportError('UNSAFE_PATH', '备份在校验期间被替换。')
            meta_flags = (os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
                          | getattr(os, 'O_CLOEXEC', 0))
            try:
                meta_fd = os.open('.newcc-backup.json', meta_flags, dir_fd=snap_fd)
            except OSError as error:
                if error.errno == errno.ENOENT:
                    raise HistoryImportError('SOURCE_MISSING', '没有找到备份。') from None
                # Symlinked or otherwise unfollowable metadata is never trusted.
                raise HistoryImportError('UNSAFE_PATH', '备份元数据无法安全打开。') from None
            with os.fdopen(meta_fd, 'rb') as handle:
                try:
                    data = json.loads(handle.read())
                except ValueError:
                    raise HistoryImportError('INVALID_DATABASE', '备份元数据无效。') from None
            if (not isinstance(data, dict) or data.get('formatVersion') != 1
                    or data.get('id') != backup_id):
                raise HistoryImportError('INVALID_DATABASE', '备份元数据无效。')
            data['pinned'] = request['pinned']
            temporary = '.newcc-backup.json.' + uuid.uuid4().hex + '.tmp'
            replaced = False
            try:
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600,
                             dir_fd=snap_fd)
                with os.fdopen(fd, 'w') as output:
                    json.dump(data, output)
                    output.flush()
                    os.fsync(output.fileno())
                os.replace(temporary, '.newcc-backup.json',
                           src_dir_fd=snap_fd, dst_dir_fd=snap_fd)
                replaced = True
                try:
                    os.fsync(snap_fd)
                except OSError:
                    # Pin is already visible; do not report "nothing changed".
                    pass
            except OSError:
                if not replaced:
                    try:
                        os.unlink(temporary, dir_fd=snap_fd)
                    except OSError:
                        pass
                    raise HistoryImportError('UNSAFE_PATH', '备份元数据无法安全写入。') from None
        finally:
            os.close(snap_fd)
    return pin_refresh_report(backups, data)


def upgrade_report(available, **extra):
    # Only bounded, non-sensitive metadata crosses the helper/IPC boundary.
    backups = []
    for item in available:
        entry = {key: item[key] for key in ('id', 'createdAt', 'schema', 'pinned')}
        if 'bytes' in item:
            entry['bytes'] = item['bytes']
        backups.append(entry)
    return {'formatVersion': 1, 'backups': backups, **extra}


def upgrade_backup_directory_version(backups):
    info = backups.lstat()
    return [info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns]


def upgrade_cache_report(control, backups, identity, report):
    """Optional compact listing cache; never let cache I/O fail maintenance."""
    try:
        if not control.exists() or not backups.exists():
            return
        directory = upgrade_backup_directory_version(backups)
        summaries = []
        for item in report['backups']:
            summary = {key: item[key] for key in ('id', 'createdAt', 'schema', 'pinned')}
            metadata = backups / ('upgrade-' + item['id']) / '.newcc-backup.json'
            version = regular_file(metadata)
            if version is None:
                return
            written = json.loads(metadata.read_text())
            if (any(written.get(key) != value for key, value in summary.items())
                    or regular_file(metadata) != version):
                return
            if 'bytes' in item:
                summary['bytes'] = item['bytes']
            summary['metadataVersion'] = version
            summaries.append(summary)
        if upgrade_backup_directory_version(backups) == directory:
            upgrade_json(control / 'upgrade-summary.json', {
                'identity': identity, 'directory': directory, 'backups': summaries,
            })
    except (OSError, ValueError, TypeError, KeyError, HistoryImportError):
        pass


def upgrade_cached_backups(control, backups, identity):
    """Read summaries without parsing per-file manifests or visiting payloads.

    Legacy/missing or stale caches request a one-time validated rebuild. Pin
    changes invalidate metadataVersion even if cache refresh was interrupted.
    """
    try:
        if not backups.exists():
            return []
        cache_path = control / 'upgrade-summary.json'
        if regular_file(cache_path) is None:
            return None
        cached = json.loads(cache_path.read_text())
        if (cached['identity'] != identity
                or cached['directory'] != upgrade_backup_directory_version(backups)):
            return None
        available = []
        for item in cached['backups']:
            backup_id = item['id']
            if (type(backup_id) is not str or '/' in backup_id or '\\' in backup_id
                    or type(item['pinned']) is not bool):
                return None
            version = regular_file(backups / ('upgrade-' + backup_id) / '.newcc-backup.json')
            if version is None or list(version) != item['metadataVersion']:
                return None
            summary = {key: item[key] for key in ('id', 'createdAt', 'schema', 'pinned')}
            if 'bytes' in item:
                if type(item['bytes']) is not int or item['bytes'] < 0:
                    return None
                summary['bytes'] = item['bytes']
            else:
                return None  # Rebuild summaries written before display sizes were cached.
            available.append(summary)
        return available if upgrade_backup_directory_version(backups) == cached['directory'] else None
    except (OSError, ValueError, TypeError, KeyError, HistoryImportError):
        return None


def upgrade_database_compatible(home, schema):
    """Bounded, non-writing guard for a previously validated runtime identity.

    Never use immutable SQLite reads when recovery state might be needed. Any
    uncertainty takes the existing offline snapshot/probe path instead. LIMIT
    bounds the version reads; no history rows or filesystem trees are scanned.
    """
    database = home / 'state.db'
    sidecars = [home / ('state.db' + suffix) for suffix in ('-wal', '-shm', '-journal')]
    before = regular_file(database)
    sidecar_versions = [regular_file(sidecar) for sidecar in sidecars]
    if any(version and version[2] for version in sidecar_versions):
        return False
    if before is None:
        return (not any(sidecar_versions) and regular_file(database) is None
                and [regular_file(sidecar) for sidecar in sidecars] == sidecar_versions)
    try:
        # immutable=1 disables locking, recovery and sidecar creation. The
        # source is never opened by a migration owner or checkpointed here.
        with closing(sqlite3.connect(database.as_uri() + '?mode=ro&immutable=1', uri=True)) as conn:
            versions = conn.execute('SELECT version FROM schema_version LIMIT 2').fetchall()
            storage = conn.execute("SELECT value FROM state_meta WHERE key='fts_storage_version' LIMIT 2").fetchall()
        compatible = (len(versions) == 1 and type(versions[0][0]) is int
                      and versions[0][0] == schema
                      and len(storage) == 1 and str(storage[0][0]) == '3')
    except sqlite3.Error:
        return False
    return (compatible and regular_file(database) == before
            and [regular_file(sidecar) for sidecar in sidecars] == sidecar_versions)


def upgrade_run(options):
    from oria_core_state import SessionDB
    from oria_core_state_common import SCHEMA_VERSION
    home = Path(options['sourceHome'])
    control = Path(options['controlDir'])
    backups = Path(options['backupDir'])
    def report(available, **extra):
        result = upgrade_report(available, **extra)
        if not options.get('planOnly') and not options.get('checkOnly'):
            upgrade_cache_report(control, backups, record, result)
        return result
    safe_directory(home)
    safe_directory(control)
    safe_directory(backups)
    if os.name == 'nt' and any(directory.is_junction() for directory in (home, control, backups)):
        raise HistoryImportError('UNSAFE_PATH', 'Managed instance paths must not be junctions.')
    # F-3: do not create oria-core-control/ or oria-core-backups/ until a path
    # actually needs to write them. A capacity (or disk-space) refusal must
    # leave both absent when they were absent. oria-core-control/ may still be
    # created by upgrade_main for the worker lock, or by the TypeScript
    # maintenance lock; oria-core-backups/ is only created below, just before
    # a real upgrade writes a journal and snapshot.
    if options.get('pin') is not None:
        # PR-6 pin/unpin is metadata-only: handled before any upgrade work,
        # no journal, no backup creation, home never touched.
        if not backups.exists():
            raise HistoryImportError('SOURCE_MISSING', '没有找到备份。')
        result = upgrade_pin(backups, options['pin'])
        if options.get('identity'):
            pin_record = {'protocol': 1, **options['identity'], 'schema': SCHEMA_VERSION, 'ftsStorageVersion': 3}
            upgrade_cache_report(control, backups, pin_record, result)
        return result
    identity = options['identity']
    record = {'protocol': 1, **identity, 'schema': SCHEMA_VERSION, 'ftsStorageVersion': 3}
    journal_path = control / 'upgrade-journal.json'
    # Recovery never replaces an existing active home. A rename gap is restored from
    # the untouched latest instance, never from a migration candidate.
    recovering = os.path.lexists(journal_path)
    if recovering:
        if options.get('checkOnly') or options.get('listOnly'):
            raise HistoryImportError('RECOVERY_REQUIRED', '实例维护尚未完成，请先重启恢复。')
        regular_file(journal_path)
        journal = json.loads(journal_path.read_text())
        transaction = journal.get('id', '')
        if str(uuid.UUID(transaction)) != transaction or journal.get('phase') not in ('copying', 'ready', 'activated'):
            raise HistoryImportError('RECOVERY_REQUIRED', 'Invalid upgrade journal.')
        # Released maintenance journals predate the branded stage paths.
        prefix = '.oria-core' if journal.get('layoutVersion') == 2 else '.hermes'
        previous = home.parent / (prefix + '-before-' + transaction)
        stage = home.parent / (prefix + '-upgrade-' + transaction)
        safe_directory(previous)
        safe_directory(stage)
        if not home.exists():
            if previous.exists():
                os.rename(previous, home)
                fsync_directory(home.parent)
            else:
                raise HistoryImportError('RECOVERY_REQUIRED', 'Active instance missing.')
        # Abandoned stages are quarantined: a killed parent's child might still own them.
        journal_path.unlink()
        fsync_directory(control)
    if not home.exists():
        return {'formatVersion': 1, 'backups': []}
    if options.get('listOnly'):
        available = upgrade_available(backups) if backups.exists() else []
        return report(available, backupBytes=backup_total_bytes(backups) if backups.exists() else 0)
    record_path = home / '.newcc-compatibility.json'
    previous_record = None
    if record_path.exists() and not options.get('restoreId'):
        regular_file(record_path)
        previous_record = json.loads(record_path.read_text())
        if (previous_record.get('protocol') != 1
                or previous_record.get('schema', SCHEMA_VERSION + 1) > SCHEMA_VERSION
                or type(previous_record.get('ftsStorageVersion')) is not int
                or previous_record['ftsStorageVersion'] not in (0, 1, 2, 3)):
            raise HistoryImportError('DOWNGRADE_BLOCKED', '实例数据比当前内置 Oria Engine 更新，请升级 Oria，或恢复兼容备份到独立实例。当前数据已保留。')
    requested = options.get('restoreId')
    cap = options.get('backupCapBytes', 20 * 1024**3)
    if type(cap) is not int or cap < 1:
        raise HistoryImportError('SIZE_LIMIT', 'Invalid backup capacity cap.')
    if (not recovering and not requested and not options.get('checkOnly') and not options.get('planOnly')
            and previous_record and all(previous_record.get(key) == record[key]
                                       for key in ('protocol', 'version', 'commit', 'appVersion', 'schema', 'ftsStorageVersion'))
            and upgrade_database_compatible(home, SCHEMA_VERSION)):
        # Keep the known process-control path's existing special-file guard
        # without traversing the instance: sockets are allowed, links are not.
        upgrade_accounted_file(home, home / 'gateway.sock')
        available = upgrade_cached_backups(control, backups, record)
        if available is not None:
            return upgrade_report(available, capBytes=cap, deletionPlan=[])
        available = upgrade_available(backups)
        return report(available, backupBytes=backup_total_bytes(backups), capBytes=cap, deletionPlan=[])
    available = upgrade_available(backups) if backups.exists() else []
    # Check space before copying DB or instance files; no core opener has run on home.
    required = upgrade_size(home) * 4 + 32 * 1024**2
    if shutil.disk_usage(home.parent).free < required:
        raise HistoryImportError('INSUFFICIENT_SPACE', '备份空间不足，未升级或修改实例。请释放空间后重试。')
    with staging_directory(home.parent, []) as work:
        baseline = SessionDB(work / 'baseline.db')
        try:
            expected, programs = bundled_schema(baseline)
        finally:
            baseline.close()
        def checked_snapshot(src):
            if not (src / 'state.db').exists():
                if any(Path(str(src / 'state.db') + suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
                    raise HistoryImportError('INVALID_DATABASE', '数据库主文件缺失，保留 sidecar 并停止升级。')
                return None, 0
            snap = snapshot(src / 'state.db', work)
            with closing(ro_connect(snap)) as conn:
                try:
                    rows = conn.execute('SELECT version FROM schema_version').fetchall()
                    if len(rows) != 1 or type(rows[0][0]) is not int:
                        raise ValueError()
                    if rows[0][0] > SCHEMA_VERSION:
                        raise HistoryImportError('DOWNGRADE_BLOCKED', '实例数据库 schema 高于当前内置 Oria Engine。请升级 Oria，或恢复兼容备份到独立实例；不会自动覆盖当前数据。')
                except (sqlite3.Error, ValueError):
                    raise HistoryImportError('UNSUPPORTED_SCHEMA', '无法识别实例数据库，请使用匹配版本进行离线检查。') from None
            version = probe(snap, expected, programs)
            return snap, version
        if requested:
            try:
                canonical_restore = str(uuid.UUID(requested)) == requested
            except ValueError:
                canonical_restore = False
            if not canonical_restore:
                raise HistoryImportError('UNSAFE_PATH', 'Invalid backup ID.')
            selected = next((item for item in available if item['id'] == requested), None)
            if not selected:
                raise HistoryImportError('SOURCE_MISSING', '没有找到备份。')
            source = backups / ('upgrade-' + requested)
            if shutil.disk_usage(home.parent).free < upgrade_size(source) * 4 + 32 * 1024**2:
                raise HistoryImportError('INSUFFICIENT_SPACE', '恢复空间不足。')
            manifest = selected.get('files')
            actual_files = {str(file.relative_to(source)) for file in source.rglob('*')
                            if not file.is_dir() and file != source / '.newcc-backup.json'}
            # Backups contain a clean DB snapshot. Never consume unverified WAL/journal
            # or copy additional configuration that was not part of the committed backup.
            if (not isinstance(manifest, dict) or not manifest
                    or actual_files != set(manifest)
                    or any(name in actual_files for name in ('state.db-wal', 'state.db-shm', 'state.db-journal'))):
                raise HistoryImportError('INVALID_DATABASE', '备份文件与完整性清单不一致，当前实例未修改。')
            for relative, digest in manifest.items():
                candidate = source / relative
                if Path(relative).is_absolute() or '..' in Path(relative).parts:
                    raise HistoryImportError('UNSAFE_PATH', 'Invalid backup manifest.')
                safe_directory(candidate.parent)
                regular_file(candidate)
                if file_digest(candidate) != digest:
                    raise HistoryImportError('INVALID_DATABASE', '备份文件校验失败，当前实例未修改。')
            if not selected.get('files'):
                raise HistoryImportError('INVALID_DATABASE', '备份缺少完整性清单。')
            snap, version = checked_snapshot(source)
            # The original may be explicitly configured on another volume. Recovered
            # homes always belong to the desktop's selectable userData siblings.
            if shutil.disk_usage(control.parent).free < upgrade_size(source) * 4 + 32 * 1024**2:
                raise HistoryImportError('INSUFFICIENT_SPACE', '恢复空间不足。')
            recovered = control.parent / ('oria-core-recovered-' + str(uuid.uuid4()))
            upgrade_copy(source, recovered)
            if snap:
                file_digest(snap, recovered / 'state.db')
                fsync_file(recovered / 'state.db')
            upgrade_json(recovered / '.newcc-recovery.json', {'backupId': requested, 'createdAt': time.time(), 'schema': version})
            fsync_directory(recovered.parent)
            return report(available, recoveredName=recovered.name)
        snap, version = checked_snapshot(home)
        if options.get('checkOnly'):
            return report(available)
        if os.name == 'nt':
            record = {'protocol': 1, **identity, 'schema': SCHEMA_VERSION, 'ftsStorageVersion': 3}
            compatible = previous_record and all(
                previous_record.get(key) == record[key]
                for key in ('protocol', 'commit', 'version', 'schema', 'ftsStorageVersion')
            ) and version in (0, SCHEMA_VERSION)
            # Fresh initialization writes only this marker. Anything else goes
            # through the existing upgrade path, including imported instances.
            marker = home / '.newcc-initialized.json'
            fresh = (
                version == 0 and previous_record is None and not record_path.is_symlink()
                and {entry.name for entry in home.iterdir()} == {marker.name}
                and regular_file(marker)
            )
            if fresh:
                initialization = json.loads(marker.read_text(encoding='utf-8'))
                fresh = (initialization.get('mode') == 'fresh'
                         and initialization.get('formatVersion') == 1)
            if compatible or fresh:
                if previous_record != record and not options.get('planOnly'):
                    upgrade_json(record_path, record)
                return report(available, backupBytes=backup_total_bytes(backups) if backups.exists() else 0,
                                      capBytes=cap, deletionPlan=[])
        if not backups.exists():
            # Same decision order as the existing-backups branch: no-op
            # (already compatible) returns before the incoming cap check,
            # so a missing backups/ directory cannot change a no-op into
            # INSUFFICIENT_SPACE. Refuse before creating the directories
            # only when a real snapshot would be needed and does not fit.
            incoming = upgrade_incoming_bound(home, previous_record)
            record = {'protocol': 1, **identity, 'schema': SCHEMA_VERSION, 'ftsStorageVersion': 3}
            if previous_record and all(previous_record.get(key) == record[key]
                                       for key in ('protocol', 'commit', 'version', 'schema', 'ftsStorageVersion')) and version in (0, SCHEMA_VERSION):
                if previous_record != record and not options.get('planOnly'):
                    upgrade_json(record_path, record)
                return report(available, backupBytes=0, capBytes=cap, deletionPlan=[])
            if incoming > cap:
                raise HistoryImportError('INSUFFICIENT_SPACE',
                    '升级备份总容量超过上限（默认 20 GiB；当前上限 ' + str(cap) + ' 字节），'
                    '清理可删除的旧快照后仍然不足。未创建备份、未删除任何内容，实例未修改。'
                    '请删除或取消固定旧备份后重试。')
            if options.get('planOnly'):
                return report(available, backupBytes=0, capBytes=cap, deletionPlan=[])
            private_dir(control)
            private_dir(backups)
        guard = windows_upgrade_backup_root if os.name == 'nt' else backup_root
        with guard(backups) as (root_fd, root_identity):
            # Budget the pending backup as the newest snapshot: upgrade_size
            # semantics plus a proven upper bound for the generated
            # .newcc-backup.json (see upgrade_incoming_bound).
            incoming = upgrade_incoming_bound(home, previous_record)
            total_bytes = backup_total_bytes(backups)
            supported = os.name == 'nt' or (root_fd is not None and pruning_supported())
            deletable = []
            entry_bytes = {}
            identities = {}
            for item in available:
                backup_id = item['id']
                if type(backup_id) is not str:
                    continue
                try:
                    canonical = str(uuid.UUID(backup_id)) == backup_id
                except ValueError:
                    canonical = False
                if not canonical:
                    continue  # Never deletable; counted as fixed bytes below.
                if not supported:
                    continue  # Fail closed: without safe pruning nothing is deletable.
                name = 'upgrade-' + backup_id
                try:
                    info = (os.lstat(backups / name) if os.name == 'nt'
                            else os.lstat(name, dir_fd=root_fd))
                except OSError:
                    continue  # Vanished mid-run; never a deletion candidate.
                if not stat.S_ISDIR(info.st_mode) or windows_reparse(info):
                    continue
                identities[backup_id] = (info.st_dev, info.st_ino)
                entry_bytes[backup_id] = tree_bytes(backups / name)
                deletable.append(item)
            fixed_bytes = total_bytes - sum(entry_bytes.values())
            planned = plan_backup_pruning(
                [dict(item, bytes=entry_bytes[item['id']]) for item in deletable]
                # The pending backup joins as the newest snapshot (never
                # deletable; its bytes ride along as `incoming`).
                + [{'id': '<incoming>', 'createdAt': float('inf'), 'pinned': False, 'bytes': 0}],
                cap, incoming, fixed_bytes)
            planned = [backup_id for backup_id in planned if backup_id != '<incoming>']
            record = {'protocol': 1, **identity, 'schema': SCHEMA_VERSION, 'ftsStorageVersion': 3}
            if previous_record and all(previous_record.get(key) == record[key]
                                       for key in ('protocol', 'commit', 'version', 'schema', 'ftsStorageVersion')) and version in (0, SCHEMA_VERSION):
                if previous_record != record and not options.get('planOnly'):
                    # planOnly never mutates the active home, not even the
                    # compatibility record on an app-shell-only change.
                    upgrade_json(record_path, record)
                # planOnly shares the real run's decisions: a no-op run deletes
                # nothing, so its plan is empty.
                return report(available, backupBytes=total_bytes, capBytes=cap,
                                      deletionPlan=[])
            planned_ids = set(planned)
            if fixed_bytes + sum(size for backup_id, size in entry_bytes.items()
                                 if backup_id not in planned_ids) + incoming > cap:
                # Never delete silently here: nothing has been created or removed.
                raise HistoryImportError('INSUFFICIENT_SPACE',
                    '升级备份总容量超过上限（默认 20 GiB；当前上限 ' + str(cap) + ' 字节），'
                    '清理可删除的旧快照后仍然不足。未创建备份、未删除任何内容，实例未修改。'
                    '请删除或取消固定旧备份后重试。')
            if options.get('planOnly'):
                return report(available, backupBytes=total_bytes, capBytes=cap,
                                      deletionPlan=planned)
            private_dir(control)
            private_dir(backups)
            transaction = str(uuid.uuid4())
            stage = home.parent / ('.oria-core-upgrade-' + transaction)
            previous = home.parent / ('.oria-core-before-' + transaction)
            backup = backups / ('upgrade-' + transaction)
            journal = {'layoutVersion': 2, 'homeName': home.name, 'id': transaction, 'phase': 'copying', 'from': previous_record, 'to': record}
            upgrade_json(journal_path, journal)
            upgrade_copy(home, backup)
            if snap:
                file_digest(snap, backup / 'state.db')
                fsync_file(backup / 'state.db')
            metadata = {'formatVersion': 1, 'id': transaction, 'createdAt': time.time(),
                        'schema': version, 'identity': previous_record, 'pinned': False,
                        'files': {str(file.relative_to(backup)): file_digest(file)
                                  for file in backup.rglob('*') if file.is_file()}}
            metadata['files'].pop('.newcc-backup.json', None)
            upgrade_json(backup / '.newcc-backup.json', metadata)
            fsync_directory(backups)
            upgrade_copy(backup, stage)
            if snap:
                file_digest(snap, stage / 'state.db')
                with closing(ro_connect(snap)) as conn:
                    counts = [conn.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] for table in ('sessions', 'messages')]
                # Only the private candidate reaches the migration opener.
                candidate = SessionDB(stage / 'state.db')
                candidate.close()
                with closing(sqlite3.connect(stage / 'state.db')) as conn:
                    conn.execute('PRAGMA wal_checkpoint(TRUNCATE)')
                    conn.execute('PRAGMA journal_mode=DELETE')
                    integrity(conn)
                    if counts != [conn.execute('SELECT COUNT(*) FROM ' + table).fetchone()[0] for table in ('sessions', 'messages')]:
                        raise HistoryImportError('INVALID_DATABASE', 'Migration changed history counts.')
                probe(stage / 'state.db', expected, programs)
                fsync_file(stage / 'state.db')
            upgrade_json(stage / '.newcc-compatibility.json', record)
            journal['phase'] = 'ready'
            upgrade_json(journal_path, journal)
            os.rename(home, previous)
            fsync_directory(home.parent)
            os.rename(stage, home)
            fsync_directory(home.parent)
            journal['phase'] = 'activated'
            upgrade_json(journal_path, journal)
            journal_path.unlink()
            fsync_directory(control)
            # Apply the pre-activation plan: count retention first, then the
            # byte cap. Identical inputs were planned before any mutation; a
            # skipped or failed deletion only keeps an extra backup and never
            # rolls back the committed upgrade.
            metadata['bytes'] = tree_bytes(backup)
            available.insert(0, metadata)
            removed_ids = set()
            for backup_id in planned:
                removed = (windows_delete_backup(backups, backup_id, identities[backup_id])
                           if os.name == 'nt'
                           else delete_backup(root_fd, root_identity, backup_id, identities.get(backup_id)))
                if removed:
                    removed_ids.add(backup_id)
            available = [item for item in available if item['id'] not in removed_ids]
            try:
                shutil.rmtree(previous)
                fsync_directory(home.parent)
            except OSError:
                pass  # Keep original home on uncertain cleanup; never roll back new data.
            return report(available, backupBytes=backup_total_bytes(backups), capBytes=cap)


def upgrade_worker_exited(pid):
    """Only a proven exit permits reclaiming a maintenance worker's lock."""
    if type(pid) is not int or not 0 < pid <= 0x7fffffff:
        return False
    if os.name != 'nt':
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        except OSError:
            return False
        return False
    # kill(pid, 0) is not a portable existence probe on Windows. Request
    # synchronization access only; never send a signal or terminate a process.
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.restype = wintypes.BOOL
    handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
    if not handle:
        return ctypes.get_last_error() == 87  # ERROR_INVALID_PARAMETER: no such PID
    try:
        return kernel.WaitForSingleObject(handle, 0) == 0  # WAIT_OBJECT_0
    finally:
        kernel.CloseHandle(handle)


def upgrade_main():
    import sys
    options = json.loads(sys.stdin.read())
    os.umask(0o077)
    child_lock = Path(options['controlDir']) / 'upgrade-worker.lock'
    acquired = False
    try:
        safe_directory(child_lock.parent)
        private_dir(child_lock.parent)
        if child_lock.exists():
            regular_file(child_lock)
            owner = json.loads(child_lock.read_text())
            pid = owner.get('pid')
            if not upgrade_worker_exited(pid):
                raise HistoryImportError('INSTANCE_BUSY', 'Upgrade worker still running or ownership uncertain.')
            child_lock.unlink()
        fd = os.open(child_lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as lock:
            json.dump({'pid': os.getpid()}, lock)
            lock.flush()
            os.fsync(lock.fileno())
        acquired = True
        with redirect_stdout(sys.stderr):
            report = upgrade_run(options)
        print(json.dumps({'ok': True, 'report': report}))
    except HistoryImportError as error:
        print(json.dumps({'ok': False, 'code': error.code, 'message': str(error)}))
    except Exception:
        print(json.dumps({'ok': False, 'code': 'RECOVERY_REQUIRED', 'message': '升级备份未完成，实例已停止。请检查兼容性、备份和可用空间后重试。'}))
    finally:
        if acquired:
            try:
                child_lock.unlink(missing_ok=True)
            except OSError:
                pass  # Stale dead-worker lock can be safely reclaimed on the next run.

upgrade_main()

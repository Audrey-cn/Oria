"""Oria offline import tree copier (directory-fd walk).

Copies the selected import tree into the staging directory by walking with
directory file descriptors opened O_NOFOLLOW per component (openat style), so
an in-root ancestor swapped for a symlink to an outside directory can never
redirect a read outside the pinned import root. Content is always read and
written through dir_fd-relative operations; symlink classification (realpath)
is only a decision hint and never a content path.

Symlink policy stays exactly #74: a link whose fully resolved target is inside
the root has the real content copied under the link's destination name;
outside/broken/loop links and special files are skipped and recorded
(reason token + relative path); hard links (nlink != 1) and a leaf file slot
that is or resolves to a directory fail the whole import UNSAFE_PATH.

Kept outside the vendored Hermes core and embedded as text in the Electron
main bundle (same spawn style as history-import.py). Interactive NDJSON
protocol on stdin/stdout; stderr is drained by the caller and never shown.
Never emits absolute paths, link targets, tokens or raw OS messages.

stdin: one request JSON line, then command lines:
    {"cmd": "continue"}                          seam acknowledgement
    {"cmd": "abort"}                             cooperative cancel
    {"cmd": "transform-result", "id", "ok", ...} sanitized content or error
stdout events:
    {"event": "progress", "files": 1 | "bytes": N}
    {"event": "seam", "name": ...}               test-only walk seam
    {"event": "transform", "id", "kind", "data"} content needing sanitizing
    {"event": "result", "ok": true, ...}         final outcome (always last)
"""
import base64
import errno
import hashlib
import json
import os
import re
import select
import signal
import stat
import sys

CHUNK = 1024 * 1024
PARSE_LIMIT = 32 * 1024 ** 2
MAX_PATH_DEPTH = 64
LARGE_FILE = 2 * 1024 ** 3
LARGE_FILE_ENTRIES = 16
SKIPPED_CAP = 100
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_NONBLOCK', 0)
DEST_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
SKIP_REASONS = ('SYMLINK_OUTSIDE_ROOT', 'SYMLINK_BROKEN', 'SYMLINK_LOOP', 'SPECIAL_FILE')
ERROR_CODES = ('UNSAFE_PATH', 'SOURCE_CHANGED', 'SIZE_LIMIT', 'INSTANCE_BUSY', 'CANCELLED', 'SOURCE_MISSING', 'IMPORT_FAILED')
ERROR_REASONS = ERROR_CODES + ('CONFIG_PARSE', 'IO_ERROR')
BACKUP_NAME = re.compile(r'^[0-9a-f]{32}\.db$')
RESERVED_TARGET_FILES = (
    '.oria-initialized.json', '.newcc-initialized.json',
    '.oria-compatibility.json', '.newcc-compatibility.json',
)
TARGET_SKIP_NAMES = RESERVED_TARGET_FILES + (
    'gateway.pid',
    'gateway.lock',
    'gateway_state.json',
    'logs',
    'cache',
)
CANCELLED = False


class CopyError(Exception):
    """Wire-level failure: code/reason/entry tokens only, never raw messages."""

    def __init__(self, code, entry='', reason=None, errno_=None):
        self.code = code if code in ERROR_CODES else 'IMPORT_FAILED'
        self.reason = reason if reason in ERROR_REASONS else self.code
        self.entry = entry
        self.errno = errno_
        super().__init__(self.code)


def check_cancelled():
    if CANCELLED:
        raise CopyError('CANCELLED')


def _on_term(_signum, _frame):
    global CANCELLED
    CANCELLED = True


def errno_token(error):
    try:
        return errno.errorcode.get(error.errno, '')
    except AttributeError:
        return ''


class Copier:
    def __init__(self, request):
        self.command = request.get('command')
        self.source = request.get('source') or ''
        self.stage = request.get('stage') or ''
        self.selection = request.get('selection') or {}
        self.test_seams = set(request.get('testSeams') or ())
        self.max_database_bytes = request.get('maxDatabaseBytes')
        self.root_fd = -1
        self.root_str = ''
        self.root_identity = None
        self.stage_fd = -1
        self.visited = set()
        self.transform_seq = 0
        self.skipped = []
        self.skipped_paths = set()
        self.large_files = []
        self.counts = {
            'copiedFiles': 0,
            'archivedFiles': 0,
            'keptConflicts': 0,
            'skippedTotal': 0,
            'largeFilesTotal': 0,
        }
        self._stdin_buffer = b''

    # ---- protocol ---------------------------------------------------------

    def emit(self, obj):
        sys.stdout.write(json.dumps(obj, separators=(',', ':')) + '\n')
        sys.stdout.flush()

    def emit_progress(self, files=0, byte_count=None):
        if byte_count is not None:
            self.emit({'event': 'progress', 'bytes': int(byte_count)})
        if files:
            self.emit({'event': 'progress', 'files': 1})

    def read_command(self):
        while True:
            check_cancelled()
            if b'\n' in self._stdin_buffer:
                line, self._stdin_buffer = self._stdin_buffer.split(b'\n', 1)
                if not line.strip():
                    continue
                return json.loads(line.decode('utf-8'))
            try:
                ready, _, _ = select.select([sys.stdin.fileno()], [], [], 0.2)
            except (InterruptedError, select.error):
                continue
            if not ready:
                continue
            chunk = os.read(sys.stdin.fileno(), 65536)
            if not chunk:
                raise CopyError('CANCELLED' if CANCELLED else 'IMPORT_FAILED')
            self._stdin_buffer += chunk

    def seam(self, name):
        if name not in self.test_seams:
            return
        self.emit({'event': 'seam', 'name': name})
        response = self.read_command()
        if response.get('cmd') == 'abort':
            raise CopyError('CANCELLED')
        if response.get('cmd') != 'continue':
            raise CopyError('IMPORT_FAILED', reason='IMPORT_FAILED')

    def transform(self, kind, data, entry):
        self.transform_seq += 1
        ident = self.transform_seq
        self.emit({
            'event': 'transform',
            'id': ident,
            'kind': kind,
            'data': base64.b64encode(data).decode('ascii'),
        })
        response = self.read_command()
        if response.get('cmd') == 'abort':
            raise CopyError('CANCELLED', entry)
        if response.get('cmd') != 'transform-result' or response.get('id') != ident:
            raise CopyError('IMPORT_FAILED', entry, reason='IMPORT_FAILED')
        if not response.get('ok'):
            code = response.get('code')
            reason = response.get('reason')
            raise CopyError(
                code if code in ERROR_CODES else 'IMPORT_FAILED',
                entry,
                reason=reason if reason in ERROR_REASONS else 'IMPORT_FAILED',
            )
        try:
            return base64.b64decode(response.get('data') or '', validate=True)
        except Exception:
            raise CopyError('IMPORT_FAILED', entry, reason='IMPORT_FAILED')

    def result_ok(self):
        self.emit({
            'event': 'result',
            'ok': True,
            'counts': dict(self.counts),
            'skipped': self.skipped,
            'skippedTotal': self.counts['skippedTotal'],
            'largeFiles': self.large_files,
            'largeFilesTotal': self.counts['largeFilesTotal'],
        })

    def result_error(self, error):
        self.emit({
            'event': 'result',
            'ok': False,
            'code': error.code,
            'reason': error.reason,
            'entry': (error.entry or '').split('/')[0],
            'errno': error.errno or '',
            'counts': dict(self.counts),
            'skipped': self.skipped,
            'skippedTotal': self.counts['skippedTotal'],
            'largeFiles': self.large_files,
            'largeFilesTotal': self.counts['largeFilesTotal'],
        })

    # ---- bookkeeping ------------------------------------------------------

    def skip(self, relative, reason):
        entry = relative.replace(os.sep, '/')
        if entry in self.skipped_paths:
            return
        self.skipped_paths.add(entry)
        self.counts['skippedTotal'] += 1
        if len(self.skipped) < SKIPPED_CAP:
            self.skipped.append({'path': entry, 'reason': reason})

    # ---- pinned-root walk primitives --------------------------------------

    def pin_directory(self, path, entry, seam):
        """Resolve aliases, then pin every component and the original leaf identity."""
        if not os.path.isabs(path):
            raise CopyError('UNSAFE_PATH', entry)
        try:
            info = os.lstat(path)
        except FileNotFoundError:
            raise CopyError('SOURCE_MISSING', entry)
        except OSError as error:
            raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISDIR(info.st_mode):
            raise CopyError('UNSAFE_PATH', entry)
        fd = -1
        try:
            resolved = os.path.realpath(path, strict=True)
            self.seam(seam)
            fd = os.open(os.sep, DIR_FLAGS, 0)
            for component in resolved.split(os.sep):
                if not component:
                    continue
                nxt = os.open(component, DIR_FLAGS, 0, dir_fd=fd)
                os.close(fd)
                fd = nxt
            opened = os.fstat(fd)
            if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino):
                raise CopyError('SOURCE_CHANGED', entry)
            return fd, resolved
        except OSError as error:
            if fd >= 0:
                os.close(fd)
            raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
        except BaseException:
            if fd >= 0:
                os.close(fd)
            raise

    def pin_root(self, entry):
        self.root_fd, self.root_str = self.pin_directory(self.source, entry, 'beforePinRoot')
        opened = os.fstat(self.root_fd)
        self.root_identity = (opened.st_dev, opened.st_ino)

    def pin_stage(self):
        self.stage_fd, _ = self.pin_directory(self.stage, '', 'beforePinStage')

    def close(self):
        for attribute in ('root_fd', 'stage_fd'):
            fd = getattr(self, attribute)
            if fd >= 0:
                os.close(fd)
                setattr(self, attribute, -1)

    def within_root(self, resolved):
        return resolved == self.root_str or resolved.startswith(self.root_str + os.sep)

    def open_parent(self, rel, entry):
        """Directory fd for dirname(rel) via O_NOFOLLOW components from the root."""
        parts = rel.split('/')
        fd = os.dup(self.root_fd)
        try:
            for component in parts[:-1]:
                try:
                    nxt = os.open(component, DIR_FLAGS, 0, dir_fd=fd)
                except OSError as error:
                    raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
                os.close(fd)
                fd = nxt
        except BaseException:
            os.close(fd)
            raise
        return fd, parts[-1]

    def stat_name(self, parent_fd, name, entry):
        try:
            return os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        except OSError as error:
            raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))

    def changed(self, first, second):
        return (
            second is None
            or (first.st_dev, first.st_ino, first.st_size, first.st_mtime_ns, first.st_ctime_ns, first.st_nlink)
            != (second.st_dev, second.st_ino, second.st_size, second.st_mtime_ns, second.st_ctime_ns, second.st_nlink)
        )

    def verify(self, parent_fd, name, opened, entry, link):
        """Root pin, entry name binding and link→target mapping re-proof."""
        try:
            root_now = os.lstat(self.root_str)
            if (
                not stat.S_ISDIR(root_now.st_mode)
                or (root_now.st_dev, root_now.st_ino) != self.root_identity
            ):
                raise CopyError('SOURCE_CHANGED', entry)
            named = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
            if stat.S_ISLNK(named.st_mode) or (named.st_dev, named.st_ino) != (opened.st_dev, opened.st_ino):
                raise CopyError('SOURCE_CHANGED', entry)
            if link is not None:
                link_path, expected = link
                try:
                    resolved = os.path.realpath(link_path, strict=True)
                except OSError as error:
                    raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
                if resolved != expected:
                    raise CopyError('SOURCE_CHANGED', entry)
        except CopyError:
            raise
        except OSError as error:
            raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))

    # ---- destination (staging tree) primitives -----------------------------

    def dest_parent(self, dest_rel, entry):
        parts = dest_rel.split('/')
        fd = os.dup(self.stage_fd)
        try:
            for component in parts[:-1]:
                try:
                    os.mkdir(component, 0o700, dir_fd=fd)
                except FileExistsError:
                    pass
                except OSError as error:
                    raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
                try:
                    nxt = os.open(component, DIR_FLAGS, 0, dir_fd=fd)
                except OSError as error:
                    raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
                os.close(fd)
                fd = nxt
        except BaseException:
            os.close(fd)
            raise
        return fd, parts[-1]

    def dest_stat(self, dest_rel, entry):
        parent_fd, name = self.dest_parent(dest_rel, entry)
        try:
            try:
                return os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
            except FileNotFoundError:
                return None
            except OSError as error:
                raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
        finally:
            os.close(parent_fd)

    def dest_mkdir(self, dest_rel, entry):
        parent_fd, name = self.dest_parent(dest_rel, entry)
        try:
            try:
                os.mkdir(name, 0o700, dir_fd=parent_fd)
            except FileExistsError:
                pass
            except OSError as error:
                raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
        finally:
            os.close(parent_fd)

    def dest_write(self, dest_rel, data, entry):
        parent_fd, name = self.dest_parent(dest_rel, entry)
        try:
            try:
                out_fd = os.open(name, DEST_FLAGS, 0o600, dir_fd=parent_fd)
            except OSError as error:
                raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
        finally:
            os.close(parent_fd)
        try:
            view = memoryview(data)
            written = 0
            while written < len(view):
                check_cancelled()
                count = os.write(out_fd, view[written:])
                if not count:
                    raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR')
                written += count
            os.fsync(out_fd)
        finally:
            os.close(out_fd)

    # ---- content reads ----------------------------------------------------

    def open_source(self, parent_fd, name, st, entry):
        try:
            src_fd = os.open(name, FILE_FLAGS, 0, dir_fd=parent_fd)
        except OSError as error:
            raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
        opened = os.fstat(src_fd)
        if self.changed(st, opened):
            os.close(src_fd)
            raise CopyError('SOURCE_CHANGED', entry)
        return src_fd, opened

    def read_verified(self, parent_fd, name, st, entry, link):
        """Bounded double-read with identity bracketing (transform slots)."""
        if st.st_size > PARSE_LIMIT:
            raise CopyError('SIZE_LIMIT', entry)
        src_fd, opened = self.open_source(parent_fd, name, st, entry)
        try:
            if opened.st_size > PARSE_LIMIT:
                raise CopyError('SIZE_LIMIT', entry)
            if opened.st_nlink != 1:
                raise CopyError('SOURCE_CHANGED', entry)
            self.verify(parent_fd, name, opened, entry, link)
            buffers = []
            hashes = []
            for _pass in (0, 1):
                os.lseek(src_fd, 0, os.SEEK_SET)
                chunks = []
                position = 0
                digest = hashlib.sha256()
                while position < opened.st_size:
                    check_cancelled()
                    chunk = os.read(src_fd, min(CHUNK, opened.st_size - position))
                    if not chunk:
                        raise CopyError('SOURCE_CHANGED', entry)
                    chunks.append(chunk)
                    digest.update(chunk)
                    position += len(chunk)
                buffers.append(b''.join(chunks))
                hashes.append(digest.hexdigest())
            after = os.fstat(src_fd)
            named = self.stat_name(parent_fd, name, entry)
            if (
                buffers[0] != buffers[1]
                or hashes[0] != hashes[1]
                or self.changed(opened, after)
                or self.changed(opened, named)
            ):
                raise CopyError('SOURCE_CHANGED', entry)
            self.verify(parent_fd, name, opened, entry, link)
            return buffers[0]
        finally:
            os.close(src_fd)

    def copy_stream(self, parent_fd, name, st, dest_rel, max_bytes, entry, link):
        """Two-pass verified streaming copy with 1 MiB chunks."""
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            raise CopyError('UNSAFE_PATH', entry)
        if max_bytes is not None and st.st_size > max_bytes:
            raise CopyError('SIZE_LIMIT', entry)
        src_fd, opened = self.open_source(parent_fd, name, st, entry)
        try:
            if max_bytes is not None and opened.st_size > max_bytes:
                raise CopyError('SIZE_LIMIT', entry)
            if not stat.S_ISREG(opened.st_mode) or opened.st_nlink != 1:
                raise CopyError('UNSAFE_PATH', entry)
            self.verify(parent_fd, name, opened, entry, link)
            dest_fd, dest_name = self.dest_parent(dest_rel, entry)
            try:
                try:
                    out_fd = os.open(dest_name, DEST_FLAGS, 0o600, dir_fd=dest_fd)
                except OSError as error:
                    raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
            finally:
                os.close(dest_fd)
            try:
                hashes = []
                for pass_no in (0, 1):
                    os.lseek(src_fd, 0, os.SEEK_SET)
                    digest = hashlib.sha256()
                    position = 0
                    while position < opened.st_size:
                        check_cancelled()
                        chunk = os.read(src_fd, min(CHUNK, opened.st_size - position))
                        if not chunk:
                            raise CopyError('SOURCE_CHANGED', entry)
                        digest.update(chunk)
                        if pass_no == 0:
                            view = memoryview(chunk)
                            written = 0
                            while written < len(view):
                                count = os.write(out_fd, view[written:])
                                if not count:
                                    raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR')
                                written += count
                            self.emit_progress(byte_count=len(chunk))
                        position += len(chunk)
                    hashes.append(digest.hexdigest())
                after = os.fstat(src_fd)
                named = self.stat_name(parent_fd, name, entry)
                if (
                    hashes[0] != hashes[1]
                    or self.changed(opened, after)
                    or self.changed(opened, named)
                ):
                    raise CopyError('SOURCE_CHANGED', entry)
                self.verify(parent_fd, name, opened, entry, link)
                os.fsync(out_fd)
            finally:
                os.close(out_fd)
        finally:
            os.close(src_fd)

    # ---- source copy (#74/#75 semantics) -----------------------------------

    def collect(self, relative, destination, transform=None, src_rel=None, expect_file=False):
        src_rel = src_rel or relative
        entry = relative.split('/')[0]
        try:
            self._collect(relative, destination, transform, src_rel, expect_file)
        except CopyError as error:
            # Entry token is always the first component of the collect-relative
            # path (withEntry parity), never the resolved target's path.
            error.entry = entry
            raise

    def _collect(self, relative, destination, transform, src_rel, expect_file):
        entry = relative.split('/')[0]
        if len(relative.split('/')) > MAX_PATH_DEPTH:
            raise CopyError('SIZE_LIMIT', entry)
        check_cancelled()
        parent_fd, name = self.open_parent(src_rel, entry)
        try:
            try:
                st = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
            except FileNotFoundError:
                return
            except OSError as error:
                raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
            link = None
            if stat.S_ISLNK(st.st_mode):
                link_path = os.path.join(self.root_str, src_rel)
                try:
                    resolved = os.path.realpath(link_path, strict=True)
                except OSError as error:
                    if error.errno in (errno.ENOENT, errno.ENOTDIR):
                        return self.skip(relative, 'SYMLINK_BROKEN')
                    if error.errno == errno.ELOOP:
                        return self.skip(relative, 'SYMLINK_LOOP')
                    raise CopyError('IMPORT_FAILED', entry, reason='IO_ERROR', errno_=errno_token(error))
                if not self.within_root(resolved):
                    return self.skip(relative, 'SYMLINK_OUTSIDE_ROOT')
                link = (link_path, resolved)
                self.seam('afterSymlinkResolve')
                # Content is read only at the resolved in-root path, reached
                # through the pinned root — never through the link, never
                # through a pathname with unpinned ancestors.
                target_rel = os.path.relpath(resolved, self.root_str)
                # Swap order: open the new parent first, so a failed open keeps
                # the old fd valid for the finally close (never double-close).
                new_fd, name = self.open_parent(target_rel, entry)
                os.close(parent_fd)
                parent_fd = new_fd
                try:
                    st = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
                except OSError as error:
                    raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
                if stat.S_ISLNK(st.st_mode):
                    raise CopyError('SOURCE_CHANGED', entry)
                src_rel = target_rel
            if stat.S_ISDIR(st.st_mode):
                if expect_file:
                    raise CopyError('UNSAFE_PATH', entry)
                identity = (st.st_dev, st.st_ino)
                if link is not None:
                    if identity in self.visited:
                        return self.skip(relative, 'SYMLINK_LOOP')
                self.visited.add(identity)
                self.walk_dir(parent_fd, name, st, relative, src_rel, destination, link)
                return
            if not stat.S_ISREG(st.st_mode):
                return self.skip(relative, 'SPECIAL_FILE')
            if st.st_nlink != 1:
                raise CopyError('UNSAFE_PATH', entry)
            existing = self.dest_stat(destination, entry)
            if existing is not None:
                self.counts['keptConflicts'] += 1
                return
            if transform is not None:
                data = self.read_verified(parent_fd, name, st, entry, link)
                self.dest_write(destination, self.transform(transform, data, entry), entry)
                # Counted against estimate totals, which use st_size (run.bytes parity).
                self.emit_progress(byte_count=st.st_size)
            else:
                self.copy_stream(parent_fd, name, st, destination, None, entry, link)
                if st.st_size >= LARGE_FILE:
                    self.counts['largeFilesTotal'] += 1
                    if len(self.large_files) < LARGE_FILE_ENTRIES:
                        self.large_files.append({'entry': relative, 'bytes': int(st.st_size)})
            self.emit_progress(files=1)
            if destination.startswith('imported-disabled/'):
                self.counts['archivedFiles'] += 1
            else:
                self.counts['copiedFiles'] += 1
        finally:
            try:
                os.close(parent_fd)
            except OSError:
                pass

    def walk_dir(self, parent_fd, name, st, relative, src_rel, destination, link):
        entry = relative.split('/')[0]
        existing = self.dest_stat(destination, entry)
        if existing is not None and not stat.S_ISDIR(existing.st_mode):
            self.counts['keptConflicts'] += 1
            return
        self.dest_mkdir(destination, entry)
        try:
            dir_fd = os.open(name, DIR_FLAGS, 0, dir_fd=parent_fd)
        except OSError as error:
            raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
        try:
            opened = os.fstat(dir_fd)
            if (opened.st_dev, opened.st_ino) != (st.st_dev, st.st_ino):
                raise CopyError('SOURCE_CHANGED', entry)
            self.verify(parent_fd, name, opened, entry, link)
            self.seam('afterDirectoryVerified')
            self.verify(parent_fd, name, opened, entry, link)
            for child in sorted(os.listdir(dir_fd)):
                check_cancelled()
                self.collect(
                    f'{relative}/{child}',
                    f'{destination}/{child}',
                    None,
                    f'{src_rel}/{child}',
                    False,
                )
            self.verify(parent_fd, name, opened, entry, link)
            after = os.fstat(dir_fd)
            if (
                after.st_ino != opened.st_ino
                or after.st_mtime_ns != opened.st_mtime_ns
                or after.st_ctime_ns != opened.st_ctime_ns
            ):
                raise CopyError('SOURCE_CHANGED', entry)
        finally:
            os.close(dir_fd)

    def run_copy(self):
        self.pin_root('source-home')
        self.pin_stage()
        # Link-to-root is a loop/duplicate: never re-traverse the root (parity
        # with the TS walk, which seeds `visited` with the root identity).
        self.visited.add(self.root_identity)
        selection = self.selection
        memories = selection.get('memories') is not False
        config = selection.get('config') is not False
        cron = selection.get('cron') is not False
        credentials = bool(selection.get('credentials'))
        extensions = bool(selection.get('extensions'))
        if memories:
            for name in ('SOUL.md', 'MEMORY.md', 'USER.md'):
                self.collect(name, name, None, None, True)
        if config:
            self.collect('config.yaml', 'config.yaml', 'config', None, True)
        if memories:
            self.collect('memories', 'memories')
        if extensions:
            self.collect('config.yaml', 'imported-disabled/config.yaml', 'archive', None, True)
        if credentials:
            self.collect('.env', '.env', 'env', None, True)
            self.collect('auth.json', 'auth.json', 'auth', None, True)
        # Extensions remain inert even when explicitly selected. Cron is archived, never scheduled.
        for name in ('skills', 'plugins', 'hooks', 'scripts', 'cron'):
            if (name == 'cron' and cron) or (name != 'cron' and extensions):
                self.collect(name, f'imported-disabled/{name}')

    # ---- reimport staging of the existing instance home -------------------

    def target_entry(self, relative):
        entry = relative.split('/')[0]
        try:
            self._target_entry(relative)
        except CopyError as error:
            error.entry = entry
            raise

    def _target_entry(self, relative):
        entry = relative.split('/')[0]
        if len(relative.split('/')) > MAX_PATH_DEPTH:
            raise CopyError('SIZE_LIMIT', entry)
        check_cancelled()
        parent_fd, name = self.open_parent(relative, entry)
        try:
            try:
                st = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
            except OSError as error:
                raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
            if stat.S_ISLNK(st.st_mode):
                raise CopyError('UNSAFE_PATH', entry)
            if stat.S_ISDIR(st.st_mode):
                self.dest_mkdir(relative, entry)
                try:
                    dir_fd = os.open(name, DIR_FLAGS, 0, dir_fd=parent_fd)
                except OSError as error:
                    raise CopyError('SOURCE_CHANGED', entry, errno_=errno_token(error))
                try:
                    opened = os.fstat(dir_fd)
                    for child in sorted(os.listdir(dir_fd)):
                        check_cancelled()
                        self.target_entry(f'{relative}/{child}')
                    after = os.fstat(dir_fd)
                    if (
                        after.st_ino != opened.st_ino
                        or after.st_mtime_ns != opened.st_mtime_ns
                        or after.st_ctime_ns != opened.st_ctime_ns
                    ):
                        raise CopyError('SOURCE_CHANGED', entry)
                finally:
                    os.close(dir_fd)
                return
            parts = relative.split('/')
            history_backup = (
                len(parts) == 2
                and parts[0] == 'history-import-backups'
                and BACKUP_NAME.match(parts[1]) is not None
            )
            max_bytes = self.max_database_bytes if (relative == 'state.db' or history_backup) else None
            self.copy_stream(parent_fd, name, st, relative, max_bytes, entry, None)
            self.emit_progress(files=1)
        finally:
            os.close(parent_fd)

    def run_copy_target(self):
        self.pin_root('instance-home')
        self.pin_stage()
        for sidecar in ('state.db-wal', 'state.db-shm', 'state.db-journal', '.history-import.lock'):
            try:
                os.stat(sidecar, dir_fd=self.root_fd, follow_symlinks=False)
            except FileNotFoundError:
                continue
            except OSError as error:
                raise CopyError('IMPORT_FAILED', sidecar, reason='IO_ERROR', errno_=errno_token(error))
            raise CopyError('INSTANCE_BUSY', sidecar)
        for name in sorted(os.listdir(self.root_fd)):
            check_cancelled()
            if name in TARGET_SKIP_NAMES:
                continue
            if name.startswith('.history-import'):
                raise CopyError('INSTANCE_BUSY', name)
            self.target_entry(name)

    def run(self):
        if self.command == 'copy':
            self.run_copy()
        elif self.command == 'copyTarget':
            self.run_copy_target()
        else:
            raise CopyError('IMPORT_FAILED', reason='INVALID_SELECTION')


def main():
    signal.signal(signal.SIGTERM, _on_term)
    signal.signal(signal.SIGINT, _on_term)
    copier = Copier({})
    try:
        copier = Copier(copier.read_command())
        copier.run()
        copier.result_ok()
    except CopyError as error:
        copier.result_error(error)
    finally:
        copier.close()


if __name__ == '__main__':
    main()

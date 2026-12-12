"""Attach a Bot shell to the desktop container whose lifecycle is owned by Oria."""

import json
import os
import re
import subprocess
from pathlib import Path

from tools.environments.base import BaseEnvironment, EnvironmentConnectionError
from tools.environments.base_output import _popen_bash
from tools.environments.docker import find_docker
from tools.environments.docker_egress import _egress_proxy_args_for_docker, _egress_enforce_on_docker
from tools.environments.remote_common import bash_argv, run_capture


_NAME = "oria-shared-desktop"
_MANAGED_ID = '{{if and .State.Running (eq (index .Config.Labels "org.oria.shared-desktop") "1")}}{{.Id}}{{end}}'
_LOCAL_ENDPOINT = re.compile(r"unix:///[^/].*|npipe:////\./pipe/[\w.-]+|tcp://(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}", re.I)


class SharedDesktopEnvironment(BaseEnvironment):
    def __init__(self, *, timeout, network):
        super().__init__(cwd="/workspace", timeout=timeout)
        if not network or (_egress_enforce_on_docker() and any(_egress_proxy_args_for_docker())):
            raise EnvironmentConnectionError("The shared desktop does not support this profile's Docker network restrictions.")
        self._docker = find_docker() or "docker"
        self._container_id = None
        self._endpoint = None
        self._target_file = Path(os.environ["ORIA_SHARED_DESKTOP_TARGET"])
        self._before_execute()

    def _query(self, args):
        try:
            return run_capture([self._docker, *args], timeout=5, check=True).stdout.strip()
        except (OSError, subprocess.SubprocessError) as error:
            raise EnvironmentConnectionError("Start the shared desktop in the Bot's Computer settings.") from error

    def _before_execute(self):
        # Electron publishes this tuple atomically after validating the desktop.
        # Ignore the child process's Docker context, which a profile can override.
        try:
            target = json.loads(self._target_file.read_bytes())
            host, container = target["host"], target["id"]
            valid = _LOCAL_ENDPOINT.fullmatch(host) and re.fullmatch(r"[0-9a-f]{64}", container)
        except (OSError, ValueError, KeyError, TypeError):
            valid = False
        if not valid:
            raise EnvironmentConnectionError("Start the managed shared desktop in the Bot's Computer settings.")
        if host != self._endpoint or container != self._container_id:
            # Never substitute a same-name container if the published instance disappeared.
            running = self._query(["--host", host, "container", "inspect", "--format", _MANAGED_ID, _NAME])
            if running != container:
                raise EnvironmentConnectionError("Reconnect the shared desktop in the Bot's Computer settings.")
            if self._container_id:
                self._mark_recreated()
            self._endpoint = host
            self._container_id = container
            self.cwd = "/workspace"
            self.init_session()

    def exec_prefix(self, *, user=None, interactive=True):
        # Streaming tools do not enter BaseEnvironment.execute().
        self._before_execute()
        return self._exec_prefix(user=user, interactive=interactive)

    def _exec_prefix(self, *, user=None, interactive=True):
        prefix = [self._docker, "--host", self._endpoint, "exec"]
        if interactive:
            prefix.append("-i")
        if user:
            prefix.extend(["-u", user])
        return [*prefix, self._container_id, "env", "-u", "VNC_PASSWORD"]

    def _run_bash(self, cmd_string, *, login=False, timeout=120, stdin_data=None):
        prefix = self._exec_prefix(interactive=stdin_data is not None)
        return _popen_bash([*prefix, *bash_argv(cmd_string, login)], stdin_data)

    def cleanup(self):
        # Releasing one Bot must never stop the desktop or remove another Bot's files.
        if self._container_id:
            try:
                run_capture([*self._exec_prefix(interactive=False), "rm", "-f", "--",
                             self._snapshot_path, self._cwd_file], timeout=3)
            finally:
                self._container_id = None

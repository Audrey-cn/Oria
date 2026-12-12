"""Resolve the effective OpenSSH alias without executing its RemoteCommand."""
from __future__ import annotations

import base64
from dataclasses import dataclass
import re
import shlex

from tools.environments.base import EnvironmentConnectionError


@dataclass(frozen=True)
class SSHRoute:
    hostname: str
    user: str
    port: int
    distro: str = ""
    start: str = "~"

    @classmethod
    def parse(cls, output: str) -> SSHRoute:
        fields = {}
        for line in output.splitlines():
            name, _, value = line.partition(" ")
            fields.setdefault(name.lower(), value.strip())
        if not all(fields.get(name) for name in ("hostname", "user", "port")):
            raise EnvironmentConnectionError("OpenSSH could not resolve the target host, user and port")
        address = (fields["hostname"], fields["user"], int(fields["port"]))
        command = fields.get("remotecommand", "none")
        if command.lower() == "none":
            return cls(*address)
        # Never replay command text from an SSH alias. Recognise only a WSL
        # launcher, a named distro and an optional POSIX working directory.
        error = EnvironmentConnectionError(
            "Unsupported SSH RemoteCommand. Select a direct host or an explicit WSL distribution (-d) and directory (--cd).")
        try:
            parts = shlex.split(command, posix=False)
        except ValueError:
            raise error from None
        parts = [part[1:-1] if part.startswith(("'", '"')) else part for part in parts]
        if parts[:1] == ["&"]:
            parts.pop(0)
        if not parts or not re.fullmatch(r"(?:.*[\\/])?wsl(?:\.exe)?", parts.pop(0), re.I):
            raise error
        options = {}
        while parts:
            flag = parts.pop(0)
            if flag == "--distribution":
                flag = "-d"
            if flag not in ("-d", "--cd") or flag in options or not parts:
                raise error
            options[flag] = parts.pop(0)
        distro, start = options.get("-d", ""), options.get("--cd", "~")
        if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._ -]{0,127}", distro):
            raise error
        if start != "~" and not re.fullmatch(r"/[A-Za-z0-9._ /-]*", start):
            raise error
        return cls(*address, distro, start)

    def launch(self, script: str) -> str:
        if not self.distro:
            return "/bin/bash -c " + shlex.quote(script)
        # Neither cmd.exe nor PowerShell sees shell syntax, path data from a
        # command, or user input. Keep stdin available for files and pipelines.
        encoded = base64.b64encode(script.encode()).decode("ascii")
        launcher = ("import os,base64;os.execl('/bin/bash','bash','-c',"
                    f"base64.b64decode('{encoded}'))")
        start = "~" if self.start == "~" else f'"{self.start}"'
        return f'wsl.exe -d "{self.distro}" --cd {start} --exec python3 -I -B -c "{launcher}"'

    def check(self) -> str:
        if self.distro:
            return ('[[ $(uname -s) == Linux && $(uname -r) == *[Mm]icrosoft* && '
                    f'${{WSL_DISTRO_NAME:-}} == {shlex.quote(self.distro)} ]]')
        return '[[ $(uname -s) == Linux || $(uname -s) == Darwin ]]'

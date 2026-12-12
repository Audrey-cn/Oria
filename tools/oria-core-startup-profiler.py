"""Opt-in stack sampling for tools/profile-oria-core-cold-start.mjs (never a runtime hook)."""
import atexit
import collections
import json
import os
import sys
import threading
import time

_started = time.perf_counter()
_samples = collections.Counter()
_stopped = threading.Event()

def _sample():
    while not _stopped.wait(0.01):
        frames = sys._current_frames()
        for thread in threading.enumerate():
            if thread.name in {"startup-profiler", "startup-profile-snapshots"}:
                continue
            frame = frames.get(thread.ident)
            stack = []
            while frame is not None:
                stack.append(f"{frame.f_code.co_filename}:{frame.f_code.co_name}:{frame.f_lineno}")
                frame = frame.f_back
            if stack:
                _samples[f"{thread.name}: " + " <- ".join(stack[:12])] += 1

def _dump():
    _stopped.set()
    target = os.environ.get("NEW_CC_STARTUP_PROFILE_DIR")
    if target:
        with open(os.path.join(target, f"stacks-{os.getpid()}.json"), "w") as out:
            json.dump({"elapsed_s": time.perf_counter() - _started, "samples": _samples.most_common()}, out)

threading.Thread(target=_sample, daemon=True, name="startup-profiler").start()
atexit.register(_dump)
# os._exit bypasses atexit in the owner. Snapshot once per second as well.
def _snapshots():
    while not _stopped.wait(0.5):
        target = os.environ.get("NEW_CC_STARTUP_PROFILE_DIR")
        if target:
            with open(os.path.join(target, f"stacks-{os.getpid()}.json"), "w") as out:
                json.dump({"elapsed_s": time.perf_counter() - _started, "samples": _samples.most_common()}, out)
threading.Thread(target=_snapshots, daemon=True, name="startup-profile-snapshots").start()

# Follow the REAL owner launch through launchd or the ordinary Popen fallback.
import subprocess
_real_popen = subprocess.Popen
_script = os.path.abspath(__file__)
def _instrument(command):
    if isinstance(command, list) and "-m" in command:
        index = command.index("-m")
        if command[index + 1] == "oria_core_cli.main":
            return command[:index] + ["-c", f"import runpy; runpy.run_path({_script!r}); runpy.run_module('oria_core_cli.main', run_name='__main__')"] + command[index + 2:]
    return command
def _popen(command, *args, **kwargs):
    return _real_popen(_instrument(command), *args, **kwargs)
subprocess.Popen = _popen
import oria_core_cli.gateway_runtime_start as _start
_real_job = _start.start_gateway_job
def _job(command, **kwargs):
    return _real_job(_instrument(command), **kwargs)
_start.start_gateway_job = _job

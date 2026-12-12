"""A live provider connection can stay half-open for minutes after laptop sleep."""

from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from agent.chat_completion_stream_monitor import StreamingWaitMonitor


def monitor():
    m = StreamingWaitMonitor()
    m._call_done = Event()
    m._mon = SimpleNamespace(last_heartbeat=98., wake_probe=None)
    m.agent = SimpleNamespace(_interrupt_requested=False, _touch_activity=Mock())
    m.last_chunk_time = {"t": 99.}
    m._attempt_stream_response = SimpleNamespace(http_version="HTTP/1.1", is_closed=False)
    m.deltas_were_sent = {"yes": True}
    m._body_response = m._attempt_stream_response
    m._shutdown_stale_attempt_socket = Mock()
    return m


def test_silent_remote_body_only_interrupted_once_after_wake_grace():
    m = monitor()
    m._check_remote_wake(46., 146.)
    m._check_remote_wake(0., 155.)
    m._shutdown_stale_attempt_socket.assert_not_called()
    m._check_remote_wake(0., 157.)
    m._check_remote_wake(0., 180.)
    m._shutdown_stale_attempt_socket.assert_called_once_with(m._attempt_stream_response)


@pytest.mark.parametrize("case", [
    "progress", "already_resumed", "new_attempt", "done", "closed", "interrupted",
    "prefill", "no_response", "multiplexed", "ordinary_silence",
])
def test_never_cut_live_or_unrelated_work(case):
    m = monitor()
    if case == "already_resumed":
        m.last_chunk_time["t"] = 145.9
    if case == "no_response":
        m._attempt_stream_response = None
    if case == "multiplexed":
        m._attempt_stream_response.http_version = "HTTP/2"
    if case == "prefill":
        m._body_response = None
    m._check_remote_wake(0. if case == "ordinary_silence" else 46., 146.)
    if case == "new_attempt":
        m._attempt_stream_response = SimpleNamespace(http_version="HTTP/1.1", is_closed=False)
    if case == "progress":
        m.last_chunk_time["t"] = 149.
    if case == "done":
        m._call_done.set()
    if case == "interrupted":
        m.agent._interrupt_requested = True
    if case == "closed":
        m._attempt_stream_response.is_closed = True
    m._check_remote_wake(0., 170.)
    m._shutdown_stale_attempt_socket.assert_not_called()


@pytest.mark.parametrize("emit", ["_emit_reasoning", "_emit_tool_started", "_emit_text"])
def test_wake_grace_covers_non_text_output_but_not_a_later_prefill(monkeypatch, emit):
    from agent import chat_completion_stream_monitor as module
    from agent.chat_completion_helpers import _StreamingCall

    m = _StreamingCall.__new__(_StreamingCall)
    m.__dict__.update(monitor().__dict__)
    m.agent = Mock(base_url="https://provider.invalid", _interrupt_requested=False)
    m.api_kwargs = {}
    m._stream_stale_timeout = 30.
    m._retry_prefix = ""
    m._body_response = None
    m.first_delta_fired = {"done": False}
    m.on_first_delta = None
    m.deltas_were_sent["yes"] = False
    m._kill_stale_stream = Mock()
    m._check_stream_lifetime = Mock()
    getattr(m, emit)("streaming")
    # First tick spans a minute of actual suspend, then 11 s awake without a byte.
    now = [100., 0.]
    ticks = iter([(160.3, 0.3), (171.3, 11.3)])
    monkeypatch.setattr(module, "time", SimpleNamespace(time=lambda: now[0]))
    monkeypatch.setattr(module, "awake_seconds", lambda: now[1])
    monkeypatch.setattr(module, "resolve_stream_max_lifetime", lambda _: 0.)

    def tick(timeout):
        try:
            now[:] = next(ticks)
        except StopIteration:
            m._call_done.set()

    m._call_done.wait = tick
    m._poll_until_done()
    m._kill_stale_stream.assert_not_called()
    m._shutdown_stale_attempt_socket.assert_called_once_with(m._attempt_stream_response)
    m._call_done.clear()
    m._attempt_stream_response = SimpleNamespace(http_version="HTTP/1.1", is_closed=False)
    m._check_remote_wake(60., 240.)
    m._check_remote_wake(0., 260.)
    assert m._shutdown_stale_attempt_socket.call_count == 1

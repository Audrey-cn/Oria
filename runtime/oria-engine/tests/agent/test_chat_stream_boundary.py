"""Only provider-confirmed endings may commit an answer or dispatch a tool batch."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest

from oria_core_constants import PARTIAL_STREAM_STUB_ID
from tests.agent.test_partial_stream_finish_reason import _make_agent
from tests.agent.test_streaming import (
    _AnthropicEventStream,
    _make_empty_chunk as empty,
    _make_stream_chunk as chunk,
    _make_tool_call_delta as call,
)


def usage():
    return SimpleNamespace(prompt_tokens=12, completion_tokens=3, total_tokens=15)


def operation():
    return chunk(tool_calls=[call(tc_id="c1", name="write_file", arguments='{"path":"file","content":"ok"}')])


def stream(*frames):
    for frame in frames:
        if isinstance(frame, Exception):
            raise frame
        yield frame


@pytest.fixture
def wire(monkeypatch):
    monkeypatch.setattr("oria_core_cli.plugins.discover_plugins", lambda: None)
    monkeypatch.setattr("model_tools.get_tool_definitions", lambda *a, **kw: [])
    monkeypatch.setattr("model_tools.check_toolset_requirements", lambda *a, **kw: {})
    agent = _make_agent()
    delivered = []
    agent.stream_delta_callback = delivered.append
    client = MagicMock()
    create = client.chat.completions.create
    monkeypatch.setattr(agent, "_create_request_openai_client", lambda **_: client)
    close = MagicMock()
    monkeypatch.setattr(agent, "_close_request_openai_client", close)
    monkeypatch.setenv("ORIA_CORE_STREAM_RETRIES", "2")
    monkeypatch.setattr("agent.chat_completion_helpers._wait_stream_retry_backoff", lambda *_: None)

    def run(*attempts):
        create.side_effect = list(attempts)
        response = agent._interruptible_streaming_api_call({})
        assert create.call_count == len(attempts)
        return response

    return SimpleNamespace(run=run, delivered=delivered, close=close, agent=agent)


@pytest.mark.parametrize("frames", [
    [chunk("fragment", usage=usage())],
    [chunk("fragment"), empty(usage=usage()), chunk(" more")],
    [chunk("fragment"), empty(usage=SimpleNamespace())],
    [chunk("fragment"), empty(usage=SimpleNamespace(completion_tokens=-1))],
])
def test_nonterminal_usage_cannot_turn_eof_into_success(wire, frames):
    response = wire.run(stream(*frames))
    assert response.id == PARTIAL_STREAM_STUB_ID
    assert response._clean_eof and response.choices[0].finish_reason == "length"
    assert response.choices[0].message.content.startswith("fragment")


@pytest.mark.parametrize("tail", [[], [empty(usage=usage())]])
def test_unconfirmed_parseable_arguments_never_reach_execution(wire, tail):
    response = wire.run(stream(operation(), *tail))
    assert response.id == PARTIAL_STREAM_STUB_ID
    assert response.choices[0].message.tool_calls is None
    assert response._dropped_tool_names == ["write_file"]


@pytest.mark.parametrize("finish", ["stop", "length", "content_filter", "tool_calls"])
@pytest.mark.parametrize("error", [httpx.RemoteProtocolError, httpx.ReadError, httpx.ReadTimeout, ConnectionResetError])
def test_transport_loss_after_finish_does_not_restart_generation(wire, finish, error):
    first = operation() if finish == "tool_calls" else chunk("already delivered")
    response = wire.run(stream(first, chunk(finish_reason=finish), error("lost trailer")))
    assert response.id != PARTIAL_STREAM_STUB_ID
    assert response.choices[0].finish_reason == finish
    message = response.choices[0].message
    if finish == "tool_calls":
        assert message.tool_calls[0].function.name == "write_file"
    else:
        assert message.content == "already delivered"
    assert wire.close.call_args.kwargs["reason"] != "stream_request_complete"


def test_explicit_error_after_stop_still_wins(wire):
    error = empty()
    error.error_message = "provider reported a failure"
    response = wire.run(stream(chunk("fragment"), chunk(finish_reason="stop"), error))
    assert response.id == PARTIAL_STREAM_STUB_ID


def test_unconfirmed_call_followed_by_trailer_drop_is_not_committed(wire):
    response = wire.run(stream(chunk("before"), operation(), httpx.ReadError("drop")),
                        stream(chunk("be"), chunk("fore"), operation(), httpx.ReadError("drop")),
                        stream(chunk("before now"), operation(), httpx.ReadError("drop")))
    assert response.id == PARTIAL_STREAM_STUB_ID
    assert response.choices[0].message.tool_calls is None
    assert response._dropped_tool_names == ["write_file"]
    assert "".join(wire.delivered) == response.choices[0].message.content == "before now"


def test_recovered_call_can_repeat_preamble_across_different_chunks(wire):
    wire.agent._stream_needs_break = True
    response = wire.run(stream(chunk("one"), chunk(" two"), operation(), httpx.ReadError("drop")),
                        stream(chunk("one t"), chunk("wo plus"), operation(), chunk(finish_reason="tool_calls")))
    assert "".join(wire.delivered) == "\n\none two plus"
    assert response.choices[0].message.content == "one two plus"
    assert response.choices[0].message.tool_calls[0].id == "c1"
    assert wire.agent._current_streamed_assistant_text.strip() == "one two plus"


def test_earlier_stop_cannot_confirm_a_later_tool_delta(wire):
    response = wire.run(stream(chunk("answer", finish_reason="stop"), operation()))
    assert response.id == PARTIAL_STREAM_STUB_ID
    assert response.choices[0].message.tool_calls is None


def test_changed_retry_preamble_keeps_its_first_words(wire):
    response = wire.run(stream(chunk("I will read"), operation(), httpx.ReadError("drop")),
                        stream(chunk("I will "), chunk("write"), operation(), chunk(finish_reason="tool_calls")))
    expected = "I will read\n\nI will write"
    assert "".join(wire.delivered) == response.choices[0].message.content == expected
    assert wire.agent._current_streamed_assistant_text == expected


@pytest.mark.parametrize("replayed", [[], [chunk("what "), chunk("I")]])
def test_retry_keeps_visible_preamble_when_replay_is_absent_or_shorter(wire, replayed):
    response = wire.run(stream(chunk("what I saw"), operation(), httpx.ReadError("drop")),
                        stream(*replayed, operation(), chunk(finish_reason="tool_calls")))
    assert response.choices[0].message.tool_calls[0].id == "c1"
    assert "".join(wire.delivered) == response.choices[0].message.content == "what I saw"
    assert wire.agent._current_streamed_assistant_text == "what I saw"


@pytest.mark.parametrize("end", [[chunk(finish_reason="stop")], [httpx.ReadError("drop")], []])
def test_retry_preserves_prior_text_once_across_multiple_reconnects(wire, end):
    response = wire.run(stream(chunk("first"), operation(), httpx.ReadError("drop")),
                        stream(chunk("second"), operation(), httpx.ReadError("drop")),
                        stream(chunk("sec"), chunk("ond, last"), *end))
    expected = "first\n\nsecond, last"
    assert "".join(wire.delivered) == response.choices[0].message.content == expected
    assert wire.agent._current_streamed_assistant_text == expected
    assert (response.id == PARTIAL_STREAM_STUB_ID) == (not end or isinstance(end[0], Exception))


def test_retry_never_exposes_private_reasoning(wire):
    response = wire.run(stream(chunk("before"), operation(), httpx.ReadError("drop")),
                        stream(chunk("be"), chunk("fore<think>private</think> after"),
                               operation(), chunk(finish_reason="tool_calls")))
    assert "".join(wire.delivered) == "before after"
    assert response.choices[0].message.tool_calls[0].id == "c1"


def test_exhausted_reconnect_without_new_text_preserves_visible_partial(wire):
    response = wire.run(stream(chunk("before"), operation(), httpx.ReadError("drop")),
                        stream(httpx.ConnectError("offline")), stream(httpx.ConnectError("offline")))
    assert response.id == PARTIAL_STREAM_STUB_ID
    assert "".join(wire.delivered) == response.choices[0].message.content == "before"


def test_reconnect_with_text_after_tool_delta_keeps_delivery_order(wire):
    response = wire.run(stream(chunk("before"), operation(), httpx.ReadError("drop")),
                        stream(operation(), chunk("after"), chunk(finish_reason="tool_calls")))
    assert "".join(wire.delivered) == response.choices[0].message.content == "before\n\nafter"


def test_reconnect_with_completed_response_suppresses_replayed_prefix(wire):
    choice = SimpleNamespace(message=SimpleNamespace(content="before, done"), finish_reason="stop")
    response = wire.run(stream(chunk("before"), operation(), httpx.ReadError("drop")),
                        SimpleNamespace(choices=[choice], model="test/model", usage=usage()))
    assert "".join(wire.delivered) == response.choices[0].message.content == "before, done"


@pytest.mark.parametrize("replay", [None, "changed"])
def test_anthropic_retry_keeps_visible_preamble_and_tool_block(wire, monkeypatch, replay):
    pytest.importorskip("anthropic")
    wire.agent.api_mode = "anthropic_messages"
    tool = SimpleNamespace(type="tool_use", name="write_file", input={"path": "file"})

    def text_event(text):
        return SimpleNamespace(type="content_block_delta", delta=SimpleNamespace(type="text_delta", text=text))

    start = SimpleNamespace(type="content_block_start", content_block=tool)
    dropped = _AnthropicEventStream([text_event("before"), start], httpx.ReadError("drop"))
    recovered = MagicMock()
    recovered.__enter__.return_value = recovered
    recovered.__iter__.return_value = iter(([text_event(replay)] if replay else []) +
                                           [start, SimpleNamespace(type="message_stop")])
    blocks = [SimpleNamespace(type="text", text=replay)] if replay else []
    recovered.get_final_message.return_value = SimpleNamespace(content=[*blocks, tool], stop_reason="tool_use")
    client = MagicMock()
    client.messages.stream.side_effect = [dropped, recovered]
    monkeypatch.setattr(wire.agent, "_create_request_anthropic_client", lambda **_: client)
    response = wire.agent._interruptible_streaming_api_call({})
    expected = "before\n\nchanged" if replay else "before"
    assert response.content[-1] is tool
    assert "".join(wire.delivered) == response.content[0].text == expected

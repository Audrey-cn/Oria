"""Focused coverage for Phase 2 Track 2A gateway channel guards.

Deliverable 4: preview-to-final reconcile, long-reply stream ceiling, and the Windows proactor
accept guard. The helpers behind the ceiling (reply file parts/cap/upload) are covered here too.
"""

import asyncio
from types import SimpleNamespace

import pytest

from gateway.stream_consumer_ceiling import StreamCeilingMixin


def _run(coro):
    return asyncio.run(coro)


# ── Preview → final reconcile ───────────────────────────────────────────────


def test_edit_carries_whole_respects_the_adapter_limit():
    from gateway.run_turn_final_reconcile import _edit_carries_whole

    adapter = SimpleNamespace(MAX_MESSAGE_LENGTH=10, SPLITS_OVERSIZED_FINAL_EDIT=False)
    assert _edit_carries_whole(adapter, "c", "a" * 10) is True
    assert _edit_carries_whole(adapter, "c", "a" * 11) is False
    adapter.SPLITS_OVERSIZED_FINAL_EDIT = True
    assert _edit_carries_whole(adapter, "c", "a" * 100) is True


def test_owns_reconcilable_preview_rejects_uncertain_or_split_delivery():
    from gateway.run_turn_final_reconcile import owns_reconcilable_preview

    consumer = SimpleNamespace(message_id="m1", adapter=object(), _turn_split_delivery=False)
    assert owns_reconcilable_preview(consumer) is True
    consumer._turn_split_delivery = True
    assert owns_reconcilable_preview(consumer) is False
    consumer._turn_split_delivery = False
    consumer.delivery_uncertain = True
    assert owns_reconcilable_preview(consumer) is False


def test_edit_preview_to_final_retries_a_flood_refusal(monkeypatch):
    import gateway.run_turn_final_reconcile as reconcile

    class Adapter:
        def __init__(self):
            self.calls = 0

        async def edit_message(self, *, chat_id, message_id, content, finalize=False):
            self.calls += 1
            if self.calls == 1:
                return SimpleNamespace(success=False, error="flood_control:1")
            return SimpleNamespace(success=True)

    monkeypatch.setattr(reconcile, "_flood_wait", lambda result: 0.0)
    monkeypatch.setattr(reconcile, "_FLOOD_WAIT_SLACK_SECS", 0.0)
    adapter = Adapter()
    result = _run(reconcile.edit_preview_to_final(adapter, "c", "m", "done"))
    assert result.success is True and adapter.calls == 2


def test_edit_preview_to_final_stops_when_turn_was_replaced(monkeypatch):
    import gateway.run_turn_final_reconcile as reconcile

    class Adapter:
        async def edit_message(self, *, chat_id, message_id, content, finalize=False):
            return SimpleNamespace(success=False, error="flood_control:1")

    monkeypatch.setattr(reconcile, "_flood_wait", lambda result: 0.0)
    monkeypatch.setattr(reconcile, "_FLOOD_WAIT_SLACK_SECS", 0.0)
    current = iter([True, False])
    result = _run(reconcile.edit_preview_to_final(
        Adapter(), "c", "m", "done", still_current=lambda: next(current)))
    assert result is reconcile.TURN_REPLACED


def test_edit_streamed_message_marks_already_sent():
    from gateway.run_turn_final_reconcile import edit_streamed_message

    class Adapter:
        async def edit_message(self, *, chat_id, message_id, content, finalize=False):
            return SimpleNamespace(success=True)

    consumer = SimpleNamespace(adapter=Adapter(), message_id="m1", metadata=None)
    source = SimpleNamespace(chat_id="c")
    response = {}
    _run(edit_streamed_message(consumer, source, response, "answer",
                               sk="s", ok=("ok",), fail_result="fail %s %s", fail_exc="exc %s %s"))
    assert response["already_sent"] is True


# ── Long-reply file handoff helpers ─────────────────────────────────────────


def test_reply_file_parts_never_splits_characters():
    from gateway.platforms.helpers import reply_file_parts

    text = "alpha\nbeta\ngamma"
    parts = reply_file_parts(text, 7)
    assert b"".join(parts) == text.encode()
    assert all(len(p) <= 7 for p in parts)


def test_reply_message_cap_requires_an_uploader():
    from gateway.platforms.helpers import reply_message_cap

    class Uploader:
        MAX_SPLIT_MESSAGES = 3

        async def send_document(self, *args, **kwargs):
            return SimpleNamespace(success=True)

    assert reply_message_cap(Uploader()) == 3
    assert reply_message_cap(SimpleNamespace(MAX_SPLIT_MESSAGES=3)) is None
    assert reply_message_cap(SimpleNamespace(MAX_SPLIT_MESSAGES=1)) is None


def test_send_reply_as_file_uploads_the_whole_text():
    from gateway.platforms.helpers import send_reply_as_file

    class Adapter:
        REPLY_FILE_MAX_BYTES = 1024

        async def send_document(self, chat_id, path, caption=None, file_name=None, reply_to=None, metadata=None):
            assert open(path, "rb").read() == b"hello"
            return SimpleNamespace(success=True, message_id="file-1")

    async def scenario():
        return await send_reply_as_file(Adapter(), "c", "hello")

    assert _run(scenario()) == ["file-1"]


# ── Stream ceiling ──────────────────────────────────────────────────────────


class _FakeConsumer(StreamCeilingMixin):
    """The subset of GatewayStreamConsumer the ceiling mixin touches."""

    _safe_limit = 4096

    def __init__(self, adapter):
        self._reset_ceiling()
        self.adapter = adapter
        self.chat_id = "c"
        self.metadata = None
        self._initial_reply_to_id = None
        self._accumulated = "x" * 100
        self._stream_ledger = self._accumulated
        self._message_id = "live"
        self._last_sent_text = self._accumulated
        self._already_sent = False
        self._preview_message_ids = set()
        self._delivered_segment_texts = []
        self._turn_split_delivery = False
        self.deleted = []
        self.marked = False

    async def _delete_previews(self, stale_ids, *, skip=None, label=""):
        self.deleted.extend(stale_ids)
        return True

    def has_delivered_text(self, text):
        return False

    def _display_payload(self, text):
        return text

    def _mark_final_delivered(self, record=None):
        self.marked = True

    async def _notify_before_finalize(self):
        pass

    def _clean_for_display(self, text):
        return text

    def _len_fn(self, text):
        return len(text)


def test_ceiling_observes_real_ids_and_unknowns():
    consumer = _FakeConsumer(SimpleNamespace())
    consumer._ceiling_observe(SimpleNamespace(success=True, message_id="a",
                                              continuation_message_ids=["b", "b"],
                                              raw_response={"message_ids": ["c"]}))
    assert consumer._ceiling_ids == {"a", "b", "c"}
    consumer._ceiling_observe(SimpleNamespace(success=True, message_id=None))
    assert consumer._ceiling_unknown == 1
    consumer._reset_ceiling()
    assert consumer._ceiling_ids == set() and consumer._ceiling_unknown == 0


def test_ceiling_deliver_reply_file_removes_old_previews(monkeypatch):
    import gateway.stream_consumer_ceiling as ceiling

    monkeypatch.setattr(ceiling, "send_reply_as_file",
                        lambda *a, **kw: asyncio.sleep(0, result=["file-1"]))

    consumer = _FakeConsumer(SimpleNamespace())
    consumer._ceiling_ids = {"old-1", "old-2"}
    result = _run(ceiling.StreamCeilingMixin._deliver_reply_file(consumer, "whole reply"))
    assert result is True
    assert consumer.deleted == ["old-1", "old-2"]
    assert consumer._accumulated == "" and consumer._message_id is None
    assert consumer.marked is True


def test_ceiling_reply_cap_uses_adapter_upload_cap():
    class Adapter:
        MAX_SPLIT_MESSAGES = 2

        async def send_document(self, *args, **kwargs):
            return SimpleNamespace(success=True)

    consumer = _FakeConsumer(Adapter())
    assert consumer._reply_cap == 2
    consumer._handoff_failed = True
    assert consumer._reply_cap is None


# ── Windows proactor accept guard ──────────────────────────────────────────


def test_dropped_peer_recognizes_connection_resets_only():
    from gateway.windows_proactor_accept import dropped_peer

    class WinError(OSError):
        pass

    reset = WinError("gone")
    reset.winerror = 64
    other = WinError("disk")
    other.winerror = 1
    assert dropped_peer(ConnectionResetError("gone")) is True
    assert dropped_peer(ConnectionAbortedError("gone")) is True
    assert dropped_peer(reset) is True
    assert dropped_peer(other) is False


def test_guarded_accept_rearms_past_a_dropped_peer():
    from gateway.windows_proactor_accept import GuardedAccept

    async def scenario():
        loop = asyncio.get_running_loop()
        calls = []

        def accept(listener):
            future = loop.create_future()
            calls.append(listener)
            if len(calls) == 1:
                loop.call_soon(future.set_exception, ConnectionResetError("gone"))
            else:
                loop.call_soon(future.set_result, ("conn", "rest"))
            return future

        guard = GuardedAccept(loop, accept)
        return await guard("listener"), len(calls)

    result, call_count = _run(scenario())
    assert result == ("conn", "rest") and call_count == 2

"""Verify the canonical desktop Stop acknowledgement even without an event subscriber."""

import asyncio
import unittest
from dataclasses import asdict
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from pydantic import ValidationError

from gateway.session_contract import SessionHandle, SessionRef
from gateway.session_controls import AuthorityConnection
from oria_core_state_runtime import RuntimeStoreError
from tui_gateway.contracts.canonical_sessions import CanonicalInterruptResult


class InterruptReceiptTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.ref = SessionRef('/isolated/profiles/review', 'task')
        self.handle = SessionHandle(self.ref, 'instance', 1, 9, 3, 'idle')
        self.stream = Mock()
        self.pause = Mock(return_value={
            'stored_session_id': 'task', 'state': 'paused-by-stop', 'revision': 4,
            'pause_reason': 'interrupted', 'items': [{
                'queue_item_id': 'pending', 'position': 0, 'text': 'follow up', 'status': 'queued',
                'dispatch_token': None, 'turn_id': None, 'created_at': 10, 'updated_at': 20,
            }],
        })
        self.authority = SimpleNamespace(
            epoch=1, profile_id=self.ref.profile_id,
            _pending_rows=Mock(return_value=[{'status': 'queued', 'request_id': 'follow-up'}]),
            _publish_pending=Mock(),
            authorize=Mock(), check_approval_generation=Mock(),
            interrupt=AsyncMock(return_value=self.handle),
            db=SimpleNamespace(pause_turn_queue_for_stop=self.pause),
            sessions={'task': SimpleNamespace(mutation_lock=asyncio.Lock(), event_stream=self.stream, held_requests=set())},
        )
        self.connection = SimpleNamespace(authority=self.authority, actor=object(), native_owner=True)

    async def interrupt(self, **options):
        return await AuthorityConnection.interrupt(
            self.connection, self.ref, {'execution_generation': 3, **options})

    async def test_desktop_receipt_and_broadcast_share_committed_snapshot(self):
        receipt = await self.interrupt(pause_desktop_queue=True)
        self.authority.check_approval_generation.assert_called_once_with('task', 3)
        self.pause.assert_called_once_with('task', epoch=1)
        self.assertEqual(self.authority.sessions['task'].held_requests, {'follow-up'})
        self.authority._publish_pending.assert_called_once_with(self.ref)
        self.stream.publish.assert_called_once_with('task', receipt['queue'], event_type='session.queue.updated')
        self.assertEqual(receipt['queue']['profile'], 'review')
        self.assertEqual(receipt['queue']['revision'], 4)
        self.assertEqual(receipt['queue']['state'], 'paused-by-stop')
        self.assertEqual(CanonicalInterruptResult.model_validate(receipt).model_dump(), receipt)
        with self.assertRaises(ValidationError):
            CanonicalInterruptResult.model_validate({**receipt, 'queue': {**receipt['queue'], 'extra': True}})

    async def test_plain_receipt_remains_a_bare_handle(self):
        receipt = await self.interrupt()
        self.assertEqual(CanonicalInterruptResult.model_validate(receipt).model_dump(), asdict(self.handle))
        self.pause.assert_not_called()
        self.stream.publish.assert_not_called()

    async def test_non_native_or_stale_stop_cannot_pause_the_queue(self):
        self.connection.native_owner = False
        with self.assertRaises(RuntimeStoreError):
            await self.interrupt(pause_desktop_queue=True)
        self.connection.native_owner = True
        self.authority.check_approval_generation.side_effect = RuntimeStoreError('stale_generation')
        with self.assertRaises(RuntimeStoreError):
            await self.interrupt(pause_desktop_queue=True)
        self.authority.interrupt.assert_not_awaited()
        self.pause.assert_not_called()
        self.stream.publish.assert_not_called()

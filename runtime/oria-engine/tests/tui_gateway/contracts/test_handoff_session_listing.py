"""Canonical session.list keeps the reviewed handoff without admitting unknown fields."""

import unittest
from types import SimpleNamespace

from pydantic import ValidationError

from gateway.session_listing import handoff_listing_fields
from gateway.session_local import _classic_cli_fields
from tui_gateway.contracts.sessions import SessionActivateResult
from tui_gateway.contracts.canonical_sessions import CanonicalListResult


class HandoffListingTest(unittest.TestCase):
    row = dict(id="target", session_id="target", title="Review", source="desktop",
               started_at=1, message_count=1, running=False)

    def test_listing_preserves_handoff_and_plain_sessions(self):
        metadata = handoff_listing_fields({
            "handoff_workflow_id": "flow",
            "handoff_id": "handoff",
            "handoff_from_profile": None,
            "handoff_from_session_id": "origin",
            "handoff_ordinal": 1,
            "handoff_context_json": '{"objective":"Review","remaining":["check"]}',
        })
        for scope in ("stored", "live"):
            result = CanonicalListResult.model_validate(
                {"scope": scope, "sessions": [self.row, {**self.row, **metadata}]}
            )
            self.assertIsNone(result.sessions[0].handoff_id)
            self.assertEqual(result.sessions[1].handoff_from.stored_session_id, "origin")
            self.assertEqual(result.sessions[1].handoff_context["remaining"], ["check"])
            wire = result.sessions[1].model_dump()
            self.assertEqual({key: wire[key] for key in metadata}, metadata)

    def test_unrecognized_and_malformed_handoff_fields_remain_invalid(self):
        for invalid in (
            {"unknown_field": True},
            {"handoff_from": {"profile": "source"}},
            {"handoff_from": {"stored_session_id": "s1", "extra": True}},
            {"handoff_context": ["bad"]},
        ):
            with self.assertRaises(ValidationError):
                CanonicalListResult.model_validate(
                    {"scope": "stored", "sessions": [{**self.row, **invalid}]}
                )


class ActivateTitleTest(unittest.TestCase):
    def test_live_session_titles_match_the_activation_contract_before_and_after_naming(self):
        for stored, expected in ((None, ""), ("Review", "Review")):
            db = SimpleNamespace(get_session=lambda _sid: {"title": stored})
            info = _classic_cli_fields(SimpleNamespace(db=db), SimpleNamespace(session_id="s"),
                                       SimpleNamespace(route="local"), None, None)
            result = SessionActivateResult.model_validate(
                {"session_id": "s", "message_count": 0, "messages": [], "info": info})
            self.assertEqual(result.info.title, expected)

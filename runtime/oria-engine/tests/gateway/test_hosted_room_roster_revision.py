"""Deterministic roster/history race probes; runnable with bundled Python without pytest."""

import copy
import os
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from gateway import hosted_room_context as context
from gateway import hosted_room_discussion as discussion
from gateway import hosted_room_driver as driver
from gateway import hosted_rooms as rooms
from gateway.hosted_room_policy_checkpoint import HostedRoomPolicyCheckpoint
from gateway.session_group_controls import update_group_members
from tui_gateway.hosted_room_service import HostedRoomService


class RosterRevisionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.env = patch.dict(os.environ, ORIA_CORE_HOME=str(self.home))
        self.env.start()
        self.addCleanup(self.env.stop)
        self.db = self.home / "state.db"
        self.profiles = ("default", "helper", "writer")
        self.members = [{"member_id": p, "profile": p, "handle": p} for p in self.profiles]
        self.gateway = rooms.local_authority_gateway_id()
        rooms.create_room(self.db, room_id="roster-room", name="Roster", members=self.members,
                          authority_gateway_id=self.gateway)

    def room(self):
        return rooms.room_state(self.db, room_id="roster-room")

    def events(self):
        return rooms.read_events(self.db, room_id="roster-room", limit=rooms.MAX_LOG_LIMIT)["events"]

    def send(self, event_id, text):
        return rooms.append_event(
            self.db, room_id="roster-room", event_id=event_id, kind="message.user",
            actor={"kind": "user", "id": "desktop"}, payload={"text": text, "thread_id": "thread"},
            authority_gateway_id=self.gateway, authority_epoch=1)

    def remove(self, *profiles):
        return update_group_members(self.db, {"room_id": "roster-room", "remove_members": list(profiles)},
                                    local_profiles=self.profiles)["room"]

    def plan(self, events=None, room=None, room_context=None):
        return discussion.plan_next_task(room or self.room(), self.events() if events is None else events,
                                         local_profiles=self.profiles, freeze_input_context=True,
                                         room_context=room_context)

    def publish(self, task, text="historical reply"):
        publication = discussion.plan_publication(self.room(), self.events(), task, status="settled",
                                                  result={"text": text}, local_profiles=self.profiles)
        for event in publication.events:
            rooms.append_event(self.db, **event.append_kwargs("roster-room"))

    def history_then_remove(self):
        self.send("old", "@default report")
        self.publish(self.plan().task)
        self.remove("default")
        self.send("new", "@helper continue")

    def test_removed_speaker_history_survives_full_replay(self):
        self.history_then_remove()
        task = self.plan().task
        self.assertEqual(task.member.profile, "helper")
        self.assertIn("@default: historical reply", task.payload["prompt"])
        self.assertNotEqual(task.member.member_id, "default")

    def test_checkpoint_and_frozen_task_keep_historical_rosters(self):
        self.history_then_remove()
        checkpoint = HostedRoomPolicyCheckpoint(self.db)
        snapshot = checkpoint.snapshot(room_id="roster-room", latest_seq=self.room()["latest_seq"])
        task = self.plan(list(snapshot.events)).task
        task_events = checkpoint.events_for_task(room_id="roster-room",
                                                source_event_seq=task.payload["source_event_seq"],
                                                input_context=task.payload["input_context"])
        rebuilt = discussion.reconstruct_task_plan(self.room(), task_events,
                    {"identity": task.identity, "payload": task.payload}, local_profiles=self.profiles)
        self.assertEqual(rebuilt.identity, task.identity)
        self.publish(rebuilt, "continued")

    def test_history_rejects_actor_not_in_its_recorded_roster(self):
        self.history_then_remove()
        events = copy.deepcopy(self.events())
        message = next(event for event in events if event["kind"] == "message.member")
        message["actor"]["profile"] = "writer"
        with self.assertRaises(discussion.DiscussionValidationError):
            self.plan(events)

    def test_single_member_replies_and_settles(self):
        self.remove("helper", "writer")
        self.send("solo", "Please answer")
        task = self.plan().task
        self.assertEqual(task.member.profile, "default")
        self.publish(task, "direct answer")
        self.assertEqual(self.plan().status, "settled")

    def test_single_member_lead_room_skips_routing_turn(self):
        self.remove("helper", "writer")
        self.send("solo", "Please answer")
        settings = {"routing": "lead", "lead_member_id": "default"}
        task = self.plan(room_context=settings).task
        self.assertNotIn("lead_routing", task.payload)
        self.publish(task, "direct answer")
        self.assertEqual(self.plan(room_context=settings).status, "settled")

    def test_removed_lead_does_not_block_pending_source(self):
        self.send("request", "Please answer")
        self.remove("default")
        task = self.plan(room_context={"routing": "lead", "lead_member_id": "default"}).task
        self.assertEqual(task.member.member_id, "helper")

    def test_removed_member_cannot_author_new_events(self):
        self.history_then_remove()
        events = self.events()
        old = copy.deepcopy(next(event for event in events if event["kind"] == "message.member"))
        old.update(seq=events[-1]["seq"] + 1, event_id="forged-after-removal")
        events.append(old)
        with self.assertRaises(discussion.DiscussionValidationError):
            self.plan(events)

    def test_malformed_event_sequence_is_a_structured_validation_error(self):
        self.send("request", "Please answer")
        for invalid in ([], {}, None, True):
            events = self.events()
            events[0]["seq"] = invalid
            with self.assertRaises(discussion.DiscussionValidationError):
                self.plan(events)

    def test_roster_still_rejects_empty_and_oversize_rooms(self):
        for members in ([], self.members * 3):
            with self.assertRaises(discussion.DiscussionValidationError):
                discussion.validate_roster(members, local_profiles=self.profiles)

    def test_history_uses_then_seated_recipients(self):
        self.history_then_remove()
        events = self.events()
        old = next(event for event in events if event["kind"] == "message.member")
        old["payload"]["recipient_member_ids"] = ["default", "helper"]
        self.assertEqual(self.plan(events).task.member.profile, "helper")

    def test_historical_profile_need_not_still_be_installed(self):
        self.history_then_remove()
        self.profiles = ("helper", "writer")
        self.assertEqual(self.plan().task.member.profile, "helper")

    def test_sparse_checkpoint_keeps_each_roster_boundary(self):
        self.history_then_remove()
        self.publish(self.plan().task, "second roster reply")
        self.remove("helper")
        self.send("last", "@writer finish")
        checkpoint = HostedRoomPolicyCheckpoint(self.db)
        snapshot = checkpoint.snapshot(room_id="roster-room", latest_seq=self.room()["latest_seq"])
        task = self.plan(list(snapshot.events)).task
        self.assertEqual(task.member.profile, "writer")
        self.assertIn("@default: historical reply", task.payload["prompt"])
        self.assertIn("@helper: second roster reply", task.payload["prompt"])

    def test_admission_rejects_roster_changed_after_planning(self):
        self.send("request", "@default answer")
        room = self.room()
        task = self.plan(room=room).task
        driver.list_tasks(self.db, room_id="roster-room")
        self.remove("default")
        with self.assertRaises(driver.StaleRoomRevisionError):
            driver.admit_task(self.db, task.identity, payload=task.payload, clock=lambda: 1,
                              expected_room_revision=room["revision"])
        self.assertEqual(driver.list_tasks(self.db, room_id="roster-room"), [])

    def test_service_replans_after_admission_roster_race(self):
        self.send("request", "Please answer")
        for profile in self.profiles[1:]:
            path = self.home / "profiles" / profile
            path.mkdir(parents=True)
            (path / "profile.yaml").write_text("description: fixture\n")
        server = SimpleNamespace(_methods={}, _sessions={}, _sessions_lock=threading.Lock())
        service = HostedRoomService(server, db_path=self.db)
        binding, = service.bindings()
        original = driver.admit_task
        attempts = []

        def raced(*args, **kwargs):
            attempts.append(kwargs.get("expected_room_revision"))
            if len(attempts) == 1:
                self.remove("default")
            return original(*args, **kwargs)

        with patch.object(driver, "admit_task", raced):
            service.prepare_room(binding)
        tasks = driver.list_tasks(self.db, room_id="roster-room")
        self.assertEqual([task["payload"]["target_profile"] for task in tasks], ["helper"])
        self.assertEqual(len(attempts), 2)
        self.assertLess(attempts[0], attempts[1])

    def test_context_write_rechecks_lead_after_concurrent_removal(self):
        original = rooms.append_event

        def raced(*args, **kwargs):
            self.remove("default")
            return original(*args, **kwargs)

        with patch.object(rooms, "append_event", raced):
            with self.assertRaises(rooms.HostedRoomError):
                context.set_room_context(self.db, room_id="roster-room", event_id="stale-lead",
                    purpose="Purpose", notes="", routing="lead", lead_member_id="default")
        self.assertNotEqual(context.room_context(self.db, room_id="roster-room")["lead_member_id"], "default")

    def test_context_retry_does_not_restore_retired_lead(self):
        first = context.set_room_context(self.db, room_id="roster-room", event_id="lead-save",
                    purpose="Purpose", notes="", routing="lead", lead_member_id="default")
        self.remove("default")
        retry = context.set_room_context(self.db, room_id="roster-room", event_id="lead-save",
                    purpose="Purpose", notes="", routing="lead", lead_member_id="default")
        self.assertEqual(retry["event"]["seq"], first["event"]["seq"])
        self.assertEqual(context.room_context(self.db, room_id="roster-room")["lead_member_id"], "helper")


if __name__ == "__main__":
    unittest.main(verbosity=2)

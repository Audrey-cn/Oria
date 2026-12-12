"""Regression tests for the state-store debug guards (event-loop sync DB calls and storage I/O
under in-memory-only locks)."""

from __future__ import annotations

import asyncio

import pytest

import oria_core_state_io_guard as io_guard
import oria_core_state_loop_guard as loop_guard


# ── Event-loop sync-DB guard ─────────────────────────────────────────────

def test_loop_guard_records_a_call_from_inside_a_loop():
    loop_guard.install("record")
    try:
        async def _call():
            assert asyncio.get_running_loop()
            loop_guard._check("read")

        asyncio.run(_call())
        records = loop_guard.recorded()
        assert records and records[0]["kind"] == "read"
        assert records[0]["site"]
        assert records[0]["thread"]
    finally:
        loop_guard.uninstall()


def test_loop_guard_raises_in_raise_mode():
    loop_guard.install("raise")
    try:
        async def _call():
            loop_guard._check("write")

        with pytest.raises(loop_guard.LoopSessionDBCall):
            asyncio.run(_call())
    finally:
        loop_guard.uninstall()


def test_loop_guard_ignores_calls_outside_a_loop():
    loop_guard.install("record")
    try:
        loop_guard._check("read")
        assert loop_guard.recorded() == []
    finally:
        loop_guard.uninstall()


def test_loop_guard_install_wraps_and_uninstall_restores_sessiondb():
    from oria_core_state import SessionDB

    original_read, original_write = SessionDB._read_ctx, SessionDB._execute_write
    try:
        assert loop_guard.install("record") == "record"
        assert SessionDB._loop_guard_installed is True
        assert SessionDB._read_ctx.__wrapped__ is original_read
        assert loop_guard.install("warn") == "warn"  # idempotent: only the mode changes
    finally:
        loop_guard.uninstall()
    assert SessionDB._read_ctx is original_read
    assert SessionDB._execute_write is original_write


def test_loop_guard_config_off_does_not_install():
    assert loop_guard.install_from_config({}) is None
    assert loop_guard.install_from_config({"gateway": {"sessiondb_loop_guard": "off"}}) is None


# ── Memory-lock storage-I/O guard ────────────────────────────────────────

def test_memory_lock_reports_the_held_critical_section():
    with io_guard.MemoryLock("session-events"):
        held = io_guard.held_sections()
    assert len(held) == 1
    assert held[0].startswith("session-events ")
    assert io_guard.held_sections() == ()


def test_check_storage_io_raises_in_raise_mode():
    previous = io_guard.set_mode("raise")
    try:
        with io_guard.MemoryLock("session-events"):
            with pytest.raises(io_guard.StorageIOUnderMemoryLock):
                io_guard.check_storage_io("read")
    finally:
        io_guard.set_mode(previous)


def test_check_storage_io_is_noop_without_locks_or_in_off_mode():
    io_guard.check_storage_io("write")  # no lock held: always free
    previous = io_guard.set_mode("off")
    try:
        with io_guard.MemoryLock("session-events"):
            io_guard.check_storage_io("write")
    finally:
        io_guard.set_mode(previous)


def test_set_mode_returns_previous_mode():
    previous = io_guard.set_mode("raise")
    try:
        assert io_guard.set_mode("warn") == "raise"
    finally:
        io_guard.set_mode(previous)

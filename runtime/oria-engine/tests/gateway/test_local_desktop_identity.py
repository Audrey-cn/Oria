"""Who counts as the Desktop app on this machine, on the unified gateway.

The welcome trial and first-run onboarding are offered only to the local Desktop. The proof is per
connection: the Desktop says it is local (``client.capabilities
{desktop_local}``), and that counts only on a connection that redeemed a native ticket.
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.waiting import async_wait_until


class _Transport:
    def __init__(self, identity):
        self.frames = []
        self.auth_identity = identity
        self.desktop_local = False

    def write(self, frame):
        self.frames.append(frame)
        return True

    def close(self):
        pass


async def _connect(tmp_path, monkeypatch, *, native=True, config=None):
    from gateway.config import GatewayConfig
    from gateway.session import SessionStore
    from gateway.session_authority import initialize_session_authority
    from gateway.session_controls import AuthorityConnection
    from tui_gateway import server

    home = tmp_path / ".oria-core"
    home.mkdir()
    if config:
        (home / "config.yaml").write_text(config, encoding="utf-8")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("ORIA_CORE_HOME", str(home))
    monkeypatch.setattr(server, "_oria_core_home", str(home))
    monkeypatch.setattr(server, "_db", None)
    monkeypatch.setattr("gateway.run._oria_core_home", home)
    for name in ("ORIA_CORE_DESKTOP", "ORIA_CORE_DASHBOARD_SESSION_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    store = SessionStore(home / "sessions", GatewayConfig())
    runner = SimpleNamespace(_session_db=store._db, session_store=store, _draining=False, adapters={},
                             _evict_cached_agent=lambda route: None, _cached_agent_for=lambda route: None,
                             _peek_session_state=lambda key: None)
    runner._adapter_for_source = lambda source: runner.adapters.get(source.platform)
    authority = await initialize_session_authority(runner, profile_id=str(home), instance_id="owner")
    identity: dict = {"user_id": "uid:1", "provider": "local", "profile_id": str(home), "instance_id": "owner"}
    if native:
        identity["native_bootstrap"] = True
    transport = _Transport(identity)
    connection = AuthorityConnection(authority, transport, identity)
    from gateway.session_local_migration import bind_native_transport
    bind_native_transport(authority, connection.actor, identity)
    return SimpleNamespace(authority=authority, connection=connection, transport=transport, runner=runner, home=home)


async def _request(conn, rid, method, params):
    from tui_gateway.ws import _dispatch_request
    reply = await _dispatch_request(conn.connection, {"jsonrpc": "2.0", "id": rid, "method": method,
                                                      "params": params}, method, conn.transport)
    if reply is None:
        def written():
            return next((f for f in conn.transport.frames if isinstance(f, dict) and f.get("id") == rid), None)
        await async_wait_until(written, timeout=20)
        reply = written()
    return reply


@pytest.mark.asyncio
async def test_a_fresh_install_is_offered_onboarding_once_the_desktop_says_it_is_local(tmp_path, monkeypatch):
    conn = await _connect(tmp_path, monkeypatch)
    try:
        before = await _request(conn, 1, "onboarding.state", {"assume_fresh": True})
        assert before["result"]["eligible"] is False

        from tui_gateway import server_requests
        await _request(conn, 2, "client.capabilities", {"server_requests": True})
        declared = await _request(conn, 3, "client.capabilities", {"desktop_local": True})
        assert "result" in declared, declared
        assert server_requests.answers_requests(conn.transport)

        after = await _request(conn, 4, "onboarding.state", {"assume_fresh": True})
        assert after["result"]["run"] is True and after["result"]["eligible"] is True, after
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_the_declaration_counts_only_on_a_native_ticket(tmp_path, monkeypatch):
    # A client that reached the gateway any other way (a dashboard token, a remote credential) is not
    # the Desktop on this machine, whatever it says.
    conn = await _connect(tmp_path, monkeypatch, native=False)
    try:
        await _request(conn, 1, "client.capabilities", {"server_requests": True, "desktop_local": True})
        state = await _request(conn, 2, "onboarding.state", {"assume_fresh": True})
        assert state["result"]["eligible"] is False
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_a_desktop_chat_runs_its_turns_as_work_for_the_local_desktop(tmp_path, monkeypatch):
    """The trial's free inference is resolved inside the turn, away from any request: the chat carries
    the fact from its creation, and only a Desktop chat created on a declared connection does."""
    from contextlib import nullcontext
    from gateway.session_local_recovery import local_source
    from gateway.session_policy import local_desktop_turn
    from oria_core_cli.anon_auth import on_local_desktop_backend

    conn = await _connect(tmp_path, monkeypatch,
                          config="model:\n  provider: openrouter\n  default: anthropic/claude-sonnet-4\n")
    try:
        await _request(conn, 1, "client.capabilities", {"server_requests": True, "desktop_local": True})
        desktop = (await _request(conn, 2, "session.create", {"source": "gui", "request_id": "a"}))["result"]
        conn.transport.desktop_local = False
        tui = (await _request(conn, 3, "session.create", {"source": "tui", "request_id": "b"}))["result"]

        def inside_turn(stored):
            source = local_source(conn.authority, stored, conn.connection.actor.subject)
            with local_desktop_turn(conn.runner, source, nullcontext()):
                return on_local_desktop_backend()

        assert inside_turn(desktop["stored_session_id"]) is True
        assert inside_turn(tui["stored_session_id"]) is False
        assert on_local_desktop_backend() is False
    finally:
        await conn.connection.close()



@pytest.mark.asyncio
@pytest.mark.parametrize("config", [None, "model:\n  default: '   '\n"], ids=["fresh", "blank"])
async def test_no_model_leaves_desktop_creation_retryable(tmp_path, monkeypatch, config):
    """A missing default cannot strand a receipt or invalidate an earlier successful create."""
    from oria_core_cli import anon_auth
    from oria_core_state_local import local_receipt

    monkeypatch.setattr(anon_auth, "current_nous_state", lambda *a, **k: None)
    conn = await _connect(tmp_path, monkeypatch, config=config)
    params = {"source": "desktop", "workspace_kind": "projectless", "request_id": "first"}
    try:
        before = conn.authority.db.session_count()
        refused = await _request(conn, 1, "session.create", {**params, "title": "First dedicated thread"})
        assert refused["error"]["message"] == "invalid_params", refused
        assert refused["error"]["data"]["field"] == "model", refused
        assert conn.authority.db.session_count() == before

        profile = conn.home / "config.yaml"
        profile.write_text("model:\n  default: configured-model\n", encoding="utf-8")
        created = await _request(conn, 2, "session.create", {**params, "title": "First dedicated thread"})
        assert "result" in created, created
        sid = created["result"]["stored_session_id"]
        assert local_receipt(conn.authority.db, sid)["policy"]["model"] == "configured-model"

        profile.write_text("{}\n", encoding="utf-8")
        # Retry by request id alone to exercise the frozen receipt, bypassing title lookup.
        retried = await _request(conn, 3, "session.create", dict(params))
        assert retried["result"]["stored_session_id"] == sid, retried
        assert conn.authority.db.session_count() == before + 1
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_a_trial_users_desktop_chat_runs_on_the_free_model(tmp_path, monkeypatch):
    """A claimed welcome trial and no configured model: the chat freezes the free model instead of
    no model at all (a launch policy with no model can never be restored)."""
    from oria_core_cli import anon_auth
    guest = {"auth_method": anon_auth.ANON_AUTH_METHOD, anon_auth.WELCOME_CLAIM_FLAG: True}
    monkeypatch.setattr(anon_auth, "current_nous_state", lambda *a, **k: guest)
    conn = await _connect(tmp_path, monkeypatch)
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        created = await _request(conn, 2, "session.create", {"source": "gui", "request_id": "a"})
        assert "result" in created, created
        from oria_core_state_local import local_receipt
        receipt = local_receipt(conn.authority.db, created["result"]["stored_session_id"])
        assert receipt["policy"]["model"] == anon_auth.GUEST_MODEL

        conn.transport.desktop_local = False
        other = await _request(conn, 3, "session.create", {"source": "gui", "request_id": "b"})
        assert "result" in other, other
        assert local_receipt(conn.authority.db, other["result"]["stored_session_id"])["policy"]["model"] == anon_auth.GUEST_MODEL
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_a_fresh_launch_claims_the_trial_and_opens_onboarding_on_it(tmp_path, monkeypatch):
    """The whole first launch: the claim mints the guest, and the chat it opens runs on the free model."""
    from oria_core_cli import anon_auth, welcome_trial
    state = {}
    guest = {"auth_method": anon_auth.ANON_AUTH_METHOD, anon_auth.WELCOME_CLAIM_FLAG: True}

    def claim(**kwargs):
        if welcome_trial.claim_blocker(assume_fresh=kwargs.get("assume_fresh", False)):
            return None
        state.update(guest)
        return dict(guest)

    monkeypatch.setattr(anon_auth, "current_nous_state", lambda *a, **k: dict(state) if state else None)
    monkeypatch.setattr(welcome_trial, "claim_desktop_free_tier", claim)
    monkeypatch.setattr(welcome_trial, "_has_nous_identity", lambda: bool(state))
    conn = await _connect(tmp_path, monkeypatch)
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        started = await _request(conn, 2, "onboarding.start",
                                 {"fresh_launch": True, "assume_fresh": True, "facts_source": "local", "locale": "en"})
        assert "result" in started, started
        resumed = await _request(conn, 3, "session.resume", {"session_id": started["result"]["stored_session_id"]})
        assert "error" not in resumed, resumed
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_the_first_local_desktop_connection_runs_the_desktop_boot_work(tmp_path, monkeypatch):
    from oria_core_cli import anon_auth, free_tier_bootstrap, onboarding_run
    from tui_gateway import server
    seen = []
    monkeypatch.setattr(onboarding_run, "latch_first_install", lambda: seen.append(anon_auth.on_local_desktop_backend()))
    monkeypatch.setattr(server, "_local_desktop_boot_started", False)
    free_tier_bootstrap.reset_for_tests()
    conn = await _connect(tmp_path, monkeypatch)
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        await _request(conn, 2, "client.capabilities", {"desktop_local": True})
        assert free_tier_bootstrap.wait_for_record(timeout=20) is not None
        assert seen == [True]
    finally:
        await conn.connection.close()
        free_tier_bootstrap.reset_for_tests()


def test_the_desktop_boot_work_runs_for_the_launch_profile_whichever_profile_connects_first(tmp_path, monkeypatch):
    """The setup record and the first-install latch belong to the launch profile. On a multiplexing
    gateway a Desktop connection runs in its own profile's scope, so a first connection for another
    profile must not build the launch record from that profile's home."""
    from agent import secret_scope
    from oria_core_cli import free_tier_bootstrap, onboarding_run
    from oria_core_constants import get_oria_core_home, get_process_oria_core_home, set_oria_core_home_override
    from tui_gateway import server
    launch = get_process_oria_core_home()
    secondary = tmp_path / "profiles" / "work"
    secondary.mkdir(parents=True)
    seen = []
    monkeypatch.setattr(onboarding_run, "latch_first_install", lambda: seen.append(get_oria_core_home()))
    monkeypatch.setattr(server, "_local_desktop_boot_started", False)
    monkeypatch.setattr(secret_scope, "_MULTIPLEX_ACTIVE", True)
    free_tier_bootstrap.reset_for_tests()
    token = set_oria_core_home_override(secondary)
    try:
        server.begin_local_desktop_boot()
        assert free_tier_bootstrap.wait_for_record(timeout=20) is not None
    finally:
        from oria_core_constants import reset_oria_core_home_override
        reset_oria_core_home_override(token)
        free_tier_bootstrap.reset_for_tests()
    assert seen == [launch]


@pytest.mark.asyncio
async def test_an_exact_create_retry_from_a_socket_not_yet_declared_local_resumes_the_chat(tmp_path, monkeypatch):
    """After a reconnect the Desktop retries ``session.create`` with the same request_id, and its
    declaration may not have landed on the new socket yet. The retry carries the same request, so it
    gets the same chat, which still runs as the local Desktop's; no viewer sees the stamp."""
    from contextlib import nullcontext
    from gateway.session_local_recovery import local_source
    from gateway.session_policy import local_desktop_turn
    from oria_core_cli.anon_auth import on_local_desktop_backend

    conn = await _connect(tmp_path, monkeypatch,
                          config="model:\n  provider: openrouter\n  default: anthropic/claude-sonnet-4\n")
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        first = await _request(conn, 2, "session.create", {"source": "gui", "request_id": "a"})
        assert "result" in first, first
        conn.transport.desktop_local = False
        retry = await _request(conn, 3, "session.create", {"source": "gui", "request_id": "a"})
        assert "result" in retry, retry
        stored = first["result"]["stored_session_id"]
        assert retry["result"]["stored_session_id"] == stored

        source = local_source(conn.authority, stored, conn.connection.actor.subject)
        with local_desktop_turn(conn.runner, source, nullcontext()):
            assert on_local_desktop_backend() is True
        from gateway.session_local import local_session_info
        from gateway.session_contract import SessionRef
        info = local_session_info(conn.authority, SessionRef(conn.authority.profile_id, stored))
        assert "desktop_local" not in info["launch_request"]
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_a_chat_opened_on_the_trial_moves_to_the_provider_the_user_connects(tmp_path, monkeypatch):
    """A trial-only chat runs on the free model; once the user connects a real provider, the same
    chat's next turn runs on that provider's model instead of asking a paid route for nous/welcome."""
    from oria_core_cli import anon_auth
    from oria_core_state_local import local_receipt
    from gateway.session_policy import restore_policy
    guest = {"auth_method": anon_auth.ANON_AUTH_METHOD, anon_auth.WELCOME_CLAIM_FLAG: True}
    monkeypatch.setattr(anon_auth, "current_nous_state", lambda *a, **k: guest)
    conn = await _connect(tmp_path, monkeypatch)
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        created = await _request(conn, 2, "session.create", {"source": "gui", "request_id": "a"})
        stored = created["result"]["stored_session_id"]

        def next_model():
            return restore_policy(local_receipt(conn.authority.db, stored)["policy"]).current_model(conn.authority)

        assert next_model() == anon_auth.GUEST_MODEL
        (Path(conn.authority.db.db_path).parent / "config.yaml").write_text(  # the owning profile's
            "model:\n  provider: openrouter\n  default: anthropic/claude-sonnet-4\n", encoding="utf-8")
        assert next_model() == "anthropic/claude-sonnet-4"
    finally:
        await conn.connection.close()


@pytest.mark.asyncio
async def test_a_desktop_boot_that_could_not_record_the_install_tries_again_on_the_next_connection(
        tmp_path, monkeypatch):
    """The gateway outlives app launches. A first boot whose install record failed (a locked
    config.yaml) is retried when the Desktop next connects, as the per-launch ``hermes serve`` did."""
    from oria_core_cli import free_tier_bootstrap, onboarding_run
    from tui_gateway import server
    attempts = []

    def latch():
        attempts.append(len(attempts))
        if len(attempts) == 1:
            raise OSError("config.yaml is locked")
        return True

    monkeypatch.setattr(onboarding_run, "latch_first_install", latch)
    monkeypatch.setattr(server, "_local_desktop_boot_started", False)
    free_tier_bootstrap.reset_for_tests()
    conn = await _connect(tmp_path, monkeypatch)
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        assert free_tier_bootstrap.wait_for_record(timeout=20) is not None
        await _request(conn, 2, "client.capabilities", {"desktop_local": True})
        await async_wait_until(lambda: len(attempts) == 2, timeout=20, what="the boot ran again")
    finally:
        await conn.connection.close()
        free_tier_bootstrap.reset_for_tests()


@pytest.mark.asyncio
async def test_a_desktop_chat_saved_before_the_mark_moved_still_resumes_and_runs_as_the_local_desktops(
        tmp_path, monkeypatch):
    """An earlier build stamped ``desktop_local`` into the frozen create request. The Desktop's exact retry
    after a reconnect never sends it, so it still gets that chat, and the chat's turns still run as
    work for the local Desktop."""
    import json
    from contextlib import nullcontext
    from gateway.session_local import publish_local_policy
    from gateway.session_local_recovery import local_source
    from gateway.session_policy import local_desktop_turn
    from oria_core_cli.anon_auth import on_local_desktop_backend
    from oria_core_state_local import POLICY_PREFIX

    conn = await _connect(tmp_path, monkeypatch,
                          config="model:\n  provider: openrouter\n  default: anthropic/claude-sonnet-4\n")
    try:
        await _request(conn, 1, "client.capabilities", {"desktop_local": True})
        stored = (await _request(conn, 2, "session.create", {"source": "gui", "request_id": "a"}))[
            "result"]["stored_session_id"]
        db = conn.authority.db

        def saved_the_old_way(c):
            key = POLICY_PREFIX + stored
            receipt = json.loads(c.execute("SELECT value FROM state_meta WHERE key=?", (key,)).fetchone()[0])
            policy = receipt["policy"]
            config = json.loads(policy["config_json"])
            config.pop("desktop_local")
            policy["config_json"] = json.dumps(config)
            policy["request_json"] = json.dumps({**json.loads(policy["request_json"]), "desktop_local": True},
                                                sort_keys=True)
            c.execute("UPDATE state_meta SET value=? WHERE key=?", (json.dumps(receipt), key))
        db._execute_write(saved_the_old_way)
        publish_local_policy(conn.authority, stored, evict=False)  # the chat as an owner restores it
        conn.transport.desktop_local = False

        retry = await _request(conn, 3, "session.create", {"source": "gui", "request_id": "a"})
        assert "result" in retry, retry
        assert retry["result"]["stored_session_id"] == stored
        source = local_source(conn.authority, stored, conn.connection.actor.subject)
        with local_desktop_turn(conn.runner, source, nullcontext()):
            assert on_local_desktop_backend() is True
    finally:
        await conn.connection.close()

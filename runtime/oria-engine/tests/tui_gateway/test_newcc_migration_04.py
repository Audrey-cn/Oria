"""NewCC gateway contract regressions migrated from the legacy root suite."""
from tests.tui_gateway.newcc_migration_support import *

def test_profile_handoff_tombstone_concurrent_retries_share_one_durable_result(
    profile_handoff_env,
    monkeypatch,
):
    from concurrent.futures import ThreadPoolExecutor
    import sqlite3

    import oria_core_profile_handoff
    from oria_core_profile_handoff import ProfileHandoffStore

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert profile_handoff_env["source_db"].delete_session("stored-source")

    barrier = threading.Barrier(2)
    real_record = ProfileHandoffStore.record_tombstone
    clock_lock = threading.Lock()
    clock_values = iter((111.0, 222.0))

    def fake_time():
        with clock_lock:
            return next(clock_values)

    def synchronized_record(self, identity, title):
        barrier.wait(timeout=5)
        return real_record(self, identity, title)

    monkeypatch.setattr(oria_core_profile_handoff.time, "time", fake_time)
    monkeypatch.setattr(ProfileHandoffStore, "record_tombstone", synchronized_record)

    def record(index):
        response = server._methods["session.handoff.tombstone"](
            f"tombstone-{index}",
            {"profile": None, "stored_session_id": "stored-source"},
        )
        assert "result" in response, response
        return response["result"]["tombstone"]

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(record, (1, 2)))

    assert results[0] == results[1]
    assert results[0]["recorded_at"] == 111.0
    store = ProfileHandoffStore(profile_handoff_env["root"])
    with sqlite3.connect(store.db_path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT profile, stored_session_id, title, recorded_at "
            "FROM profile_handoff_tombstones"
        ).fetchall()
        workflow = conn.execute(
            "SELECT source_tombstone_title, updated_at "
            "FROM profile_handoff_workflows WHERE workflow_id = ?",
            (preview["workflow_id"],),
        ).fetchone()
    assert [dict(row) for row in rows] == [results[0]]
    assert workflow["source_tombstone_title"] == results[0]["title"]
    assert workflow["updated_at"] == results[0]["recorded_at"]


def test_profile_handoff_tombstone_replays_from_global_ledger_after_profile_removal(
    profile_handoff_env,
    monkeypatch,
):
    from oria_core_state import SessionDB

    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    target_id = committed["stored_session_id"]
    target_db = SessionDB(db_path=profile_handoff_env["target_home"] / "state.db")
    try:
        assert target_db.delete_session(target_id)
    finally:
        target_db.close()

    params = {"profile": "compliance", "stored_session_id": target_id}
    first = _profile_handoff_call("session.handoff.tombstone", params)

    runtime = server._profile_handoff_runtime
    original_exists = runtime._profile_session_exists
    local_checks = []

    def reject_profile_db_access(identity):
        local_checks.append(identity)
        raise AssertionError("global tombstone replay must not open a Profile-local DB")

    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr(runtime, "_profile_session_exists", reject_profile_db_access)

    retry_response = server._methods["session.handoff.tombstone"](
        "tombstone-retry",
        params,
    )

    assert retry_response["result"] == first
    assert local_checks == []

    monkeypatch.setattr(runtime, "_profile_session_exists", original_exists)
    wrong_profile = server._methods["session.handoff.tombstone"](
        "tombstone-wrong-profile",
        {"profile": None, "stored_session_id": target_id},
    )
    wrong_session = server._methods["session.handoff.tombstone"](
        "tombstone-wrong-session",
        {"profile": "compliance", "stored_session_id": f"{target_id}-other"},
    )

    assert wrong_profile["error"]["code"] == 4007
    assert wrong_session["error"]["code"] == 4007


def test_profile_handoff_tombstone_accepts_explicit_launch_profile_root(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    assert profile_handoff_env["source_db"].delete_session("stored-source")

    tombstone = _profile_handoff_call(
        "session.handoff.tombstone",
        {"profile": None, "stored_session_id": "stored-source"},
    )["tombstone"]

    assert tombstone["profile"] is None
    assert tombstone["stored_session_id"] == "stored-source"
    assert tombstone["title"] == "Claims review"


def test_profile_handoff_tombstone_requires_the_session_to_be_deleted_first(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    response = server._methods["session.handoff.tombstone"](
        "tombstone-test",
        {"profile": None, "stored_session_id": "stored-source"},
    )

    assert response["error"] == {
        "code": 4090,
        "message": "session must be deleted before recording its handoff tombstone",
    }
    assert _profile_handoff_call("session.handoff.list", {})["tombstones"] == []


def test_profile_handoff_tombstone_rejects_prepared_only_lineage(
    profile_handoff_env,
):
    _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )
    assert profile_handoff_env["source_db"].delete_session("stored-source")

    response = server._methods["session.handoff.tombstone"](
        "tombstone-test",
        {"profile": None, "stored_session_id": "stored-source"},
    )

    assert response["error"]["code"] == 4007
    assert "committed Profile handoff workflow" in response["error"]["message"]
    assert _profile_handoff_call("session.handoff.list", {})["tombstones"] == []


@pytest.mark.parametrize(
    "params",
    [
        {"profile": "compliance", "stored_session_id": "unknown"},
        {"profile": None, "stored_session_id": "unknown"},
        {"profile": "Compliance", "stored_session_id": "stored-source"},
        {"profile": None},
        {"profile": None, "stored_session_id": "stored-source", "title": "forged"},
    ],
)
def test_profile_handoff_tombstone_fails_closed_for_unknown_or_malformed_identity(
    profile_handoff_env,
    params,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    response = server._methods["session.handoff.tombstone"]("tombstone-test", params)

    assert response["error"]["code"] in {4006, 4007}
    assert _profile_handoff_call("session.handoff.list", {})["tombstones"] == []


def test_profile_handoff_target_build_is_cache_stable_and_profile_isolated(
    profile_handoff_env, monkeypatch
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )
    target_home = profile_handoff_env["target_home"]
    (profile_handoff_env["root"] / "config.yaml").write_text(
        "agent:\n  system_prompt: SOURCE_PRIVATE_PROMPT\n",
        encoding="utf-8",
    )
    (target_home / "config.yaml").write_text(
        "agent:\n  system_prompt: TARGET_STABLE_PROMPT\n",
        encoding="utf-8",
    )
    server._cfg_cache = None
    server._cfg_mtime = None
    server._cfg_path = None
    built = []

    class FakeAgent:
        def __init__(self, **kwargs):
            self.kwargs = kwargs
            built.append(kwargs)

    monkeypatch.setattr("run_agent.AIAgent", FakeAgent)
    monkeypatch.setattr(server, "_resolve_startup_runtime", lambda: ("model", "test"))
    monkeypatch.setattr(
        server,
        "_resolve_runtime_with_fallback",
        lambda _kwargs: server._RuntimeFallbackResolution(
            {
                "provider": "test",
                "base_url": "http://invalid",
                "api_key": "test",
                "api_mode": "chat_completions",
            },
            None,
            False,
        ),
    )
    monkeypatch.setattr(server, "_load_enabled_toolsets", lambda _platform: ["target-only"])
    monkeypatch.setattr(server, "_load_fallback_model", lambda: [])

    token = set_oria_core_home_override(target_home)
    try:
        first = server._make_agent(
            "build-1",
            committed["stored_session_id"],
            session_id=committed["stored_session_id"],
        )
        server._cfg_cache = None
        server._cfg_mtime = None
        server._cfg_path = None
        second = server._make_agent(
            "build-2",
            committed["stored_session_id"],
            session_id=committed["stored_session_id"],
        )
    finally:
        reset_oria_core_home_override(token)

    assert first.kwargs["ephemeral_system_prompt"] == "TARGET_STABLE_PROMPT"
    assert second.kwargs["ephemeral_system_prompt"] == first.kwargs[
        "ephemeral_system_prompt"
    ]
    assert all(
        "SOURCE_PRIVATE_PROMPT" not in str(kwargs.get("ephemeral_system_prompt") or "")
        for kwargs in built
    )
    assert first.kwargs["enabled_toolsets"] == ["target-only"]

    from oria_core_state import SessionDB

    db = SessionDB(db_path=target_home / "state.db")
    try:
        history = db.get_messages_as_conversation(committed["stored_session_id"])
    finally:
        db.close()
    assert [message["role"] for message in history] == ["user", "assistant"]
    assert sum("PROFILE HANDOFF CONTEXT" in message["content"] for message in history) == 1
    assert all(
        left["role"] != right["role"]
        for left, right in zip(history, history[1:])
    )


def test_profile_handoff_live_reuse_requires_exact_profile_identity(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    target_id = "handoff_" + preview["handoff_id"][:24]
    server._sessions["foreign-live"] = server._deferred_session_record(
        target_id,
        cols=80,
        cwd=str(profile_handoff_env["root"]),
        history=[],
        lease=None,
        source="desktop",
        profile_home=None,
    )

    committed = _profile_handoff_call(
        "session.handoff.commit", {"preview_token": preview["preview_token"]}
    )

    assert committed["session_id"] != "foreign-live"
    assert server._sessions["foreign-live"]["profile_home"] is None
    assert server._sessions[committed["session_id"]]["profile_home"] == str(
        profile_handoff_env["target_home"]
    )


def test_profile_handoff_live_reuse_fails_closed_on_exact_identity_ambiguity(
    profile_handoff_env,
):
    preview = _profile_handoff_call(
        "session.handoff.prepare",
        {
            "source_session_id": "stored-source",
            "target_profile": "compliance",
        },
    )["preview"]
    target_id = "handoff_" + preview["handoff_id"][:24]
    for sid in ("ambiguous-a", "ambiguous-b"):
        server._sessions[sid] = server._deferred_session_record(
            target_id,
            cols=80,
            cwd=str(profile_handoff_env["target_home"]),
            history=[],
            lease=None,
            source="desktop",
            profile_home=profile_handoff_env["target_home"],
        )

    response = server._methods["session.handoff.commit"](
        "r", {"preview_token": preview["preview_token"]}
    )

    assert response["error"]["code"] == 4092
    assert "ambiguous live session identity" in response["error"]["message"]


def test_prompt_submit_dispatches_to_compute_host_when_turn_isolation_enabled(monkeypatch):
    class FakeSupervisor:
        def __init__(self):
            self.frames = []
            self.callback = None

        def submit_turn(self, frame, *, on_complete=None):
            self.frames.append(frame)
            self.callback = on_complete
            return frame["request_id"]

    monkeypatch.setattr(server, "_claim_active_session_slot", lambda *a, **kw: (None, None))
    fake_supervisor = FakeSupervisor()
    seed_history = [{"role": "user", "content": "previous"}]
    server._sessions["iso-sid"] = _session(
        history=list(seed_history),
        cwd="/repo/worktree",
        profile_home="/profiles/work",
        source="desktop",
        workspace_kind="project",
        project_id="p_repo",
        projectless_output_directory=None,
        parent_session_id="parent-stored",
        _explicit_workspace_identity=True,
    )
    server._sessions["iso-sid"]["agent"] = None
    server._sessions["iso-sid"]["agent_ready"] = threading.Event()
    parent_writes = {"ensure_session": 0, "persist_seed": 0}
    monkeypatch.setattr(
        server,
        "_load_cfg",
        lambda: {"dashboard": {"turn_isolation": True}},
    )
    monkeypatch.setattr(
        server,
        "_ensure_session_db_row",
        lambda _session: parent_writes.__setitem__(
            "ensure_session", parent_writes["ensure_session"] + 1
        ),
    )
    monkeypatch.setattr(
        server,
        "_persist_branch_seed",
        lambda session: (
            parent_writes.__setitem__(
                "persist_seed", parent_writes["persist_seed"] + 1
            ),
            session.__setitem__("_branch_seed_persisted", True),
        ),
    )
    monkeypatch.setattr(server, "_get_compute_host_supervisor", lambda _cfg=None: fake_supervisor)

    try:
        resp = server.handle_request(
            {
                "id": "submit",
                "method": "prompt.submit",
                "params": {"session_id": "iso-sid", "text": "hello"},
            }
        )
        assert resp["result"] == {"status": "streaming", "turn_isolation": True}
        assert fake_supervisor.frames[0]["type"] == "turn.start"
        assert fake_supervisor.frames[0]["sid"] == "iso-sid"
        assert fake_supervisor.frames[0]["text"] == "hello"
        assert fake_supervisor.frames[0]["history"] == seed_history
        assert fake_supervisor.frames[0] | {
            "workspace_kind": "project",
            "project_id": "p_repo",
            "projectless_output_directory": None,
            "parent_session_id": "parent-stored",
            "branch_seed_persisted": True,
        } == fake_supervisor.frames[0]
        assert server._sessions["iso-sid"]["history"] == seed_history
        assert parent_writes == {"ensure_session": 1, "persist_seed": 1}
        assert server._sessions["iso-sid"]["running"] is True

        fake_supervisor.callback(
            {
                "type": "turn.end",
                "sid": "iso-sid",
                "request_id": "submit",
                "history_version": 1,
            }
        )
        assert server._sessions["iso-sid"]["running"] is False
        assert server._sessions["iso-sid"]["history_version"] == 1
    finally:
        server._sessions.pop("iso-sid", None)


def test_history_to_messages_preserves_tool_calls_for_resume_display():
    history = [
        {"role": "user", "content": "first prompt"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "call_1",
                    "function": {
                        "name": "search_files",
                        "arguments": json.dumps({"pattern": "resume"}),
                    },
                }
            ],
        },
        {
            "role": "tool",
            "content": json.dumps({"matches": ["src/a.ts"]}),
            "tool_call_id": "call_1",
        },
        {"role": "assistant", "content": "first answer"},
        {"role": "user", "content": "second prompt"},
    ]

    assert server._history_to_messages(history) == [
        {"role": "user", "text": "first prompt"},
        {
            "args": {"pattern": "resume"},
            "context": "resume",
            "name": "search_files",
            "role": "tool",
            "result": json.dumps({"matches": ["src/a.ts"]}),
            "status": "complete",
            "tool_call_id": "call_1",
        },
        {"role": "assistant", "text": "first answer"},
        {"role": "user", "text": "second prompt"},
    ]


@pytest.mark.parametrize("omit_messages", [False, True])
def test_session_resume_uses_parent_lineage_for_display(monkeypatch, omit_messages):
    captured = {}
    target = "tip-omit" if omit_messages else "tip-full"

    class FakeDB:
        def get_session(self, target):
            return {"id": target, "source": "desktop", "workspace_kind": "projectless"}

        def reopen_session(self, target):
            captured["reopened"] = target

        def get_resume_conversations(self, session_id):
            return (
                self.get_messages_as_conversation(session_id, repair_alternation=True),
                self.get_messages_as_conversation(session_id, include_ancestors=True),
            )

        def get_ancestor_display_prefix(self, _sid):
            return []

        def get_messages_as_conversation(
            self,
            target,
            include_ancestors=False,
            repair_alternation=False,
            include_row_ids=False,
            **_kwargs,
        ):
            captured.setdefault("history_calls", []).append(
                (target, include_ancestors, include_row_ids)
            )
            return (
                [
                    {"role": "user", "content": "root prompt"},
                    {"role": "assistant", "content": "root answer"},
                ]
                if include_ancestors
                else [{"role": "user", "content": "tip prompt"}]
            )

    monkeypatch.setattr(server, "_get_db", lambda: FakeDB())
    monkeypatch.setattr(server, "_enable_gateway_prompts", lambda: None)
    monkeypatch.setattr(server, "_set_session_context", lambda target, cwd=None: [])
    monkeypatch.setattr(server, "_clear_session_context", lambda tokens: None)
    monkeypatch.setattr(
        server,
        "_make_agent",
        lambda *args, **kwargs: types.SimpleNamespace(model="test"),
    )
    monkeypatch.setattr(
        server,
        "_session_info",
        lambda agent, *a, **_kwargs: {"model": "test", "tools": {}, "skills": {}},
    )
    monkeypatch.setattr(
        server, "_init_session", lambda sid, key, agent, history, cols=80, **kwargs:
            server._sessions.__setitem__(sid, _session(agent=agent, session_key=key, history=history, **kwargs))
    )
    # The deferred pre-warm timer is neutered module-wide by the autouse
    # _neuter_agent_prewarm_timer fixture; this test only asserts the
    # returned display history.

    params = {"session_id": target, "source": "desktop"}
    if omit_messages:
        params["omit_messages"] = True
    resp = server.handle_request(
        {"id": "1", "method": "session.resume", "params": params}
    )

    expected = [] if omit_messages else [
        {"role": "user", "text": "root prompt"},
        {"role": "assistant", "text": "root answer"},
    ]
    assert resp["result"]["messages"] == expected
    assert resp["result"]["message_count"] == (1 if omit_messages else 2)
    assert resp["result"]["messages_omitted"] is omit_messages
    assert resp["result"]["workspace_kind"] == "projectless"
    assert resp["result"]["cwd"] is None
    assert resp["result"]["info"]["cwd"]
    expected_calls = [(target, False, True)] if omit_messages else [
        (target, False, False),
        (target, True, False),
    ]
    assert captured["history_calls"] == expected_calls


def test_session_resume_passes_stored_runtime_to_agent(monkeypatch):
    captured = {}

    class FakeDB:
        def get_session(self, target):
            return {
                "id": target,
                "source": "desktop", "workspace_kind": "projectless",
                "cwd": server._default_session_cwd(),
                "projectless_output_directory": server._default_session_cwd(),
                "model": "gpt-5.4",
                "billing_provider": "openai-codex",
                "model_config": '{"reasoning_config":{"enabled":true,"effort":"high"},"service_tier":"priority","base_url":"https://custom.example/v1","api_mode":"chat_completions"}',
            }

        def reopen_session(self, target):
            pass

        def get_resume_conversations(self, session_id):
            return (
                self.get_messages_as_conversation(session_id, repair_alternation=True),
                self.get_messages_as_conversation(session_id, include_ancestors=True),
            )

        def get_ancestor_display_prefix(self, _sid):
            return []

        def get_messages_as_conversation(self, target, include_ancestors=False, repair_alternation=False, **_kwargs):
            return [{"role": "user", "content": "hello"}]

    def fake_make_agent(sid, key, session_id=None, session_db=None, **kwargs):
        captured.update(kwargs)
        return types.SimpleNamespace(model="gpt-5.4", provider="openai-codex")

    monkeypatch.setattr(server, "_get_db", lambda: FakeDB())
    monkeypatch.setattr(server, "_enable_gateway_prompts", lambda: None)
    monkeypatch.setattr(server, "_set_session_context", lambda target, cwd=None: [])
    monkeypatch.setattr(server, "_clear_session_context", lambda tokens: None)
    monkeypatch.setattr(server, "_make_agent", fake_make_agent)
    monkeypatch.setattr(server, "_session_info", lambda agent, session=None, **_kwargs: {
        "model": agent.model, "provider": agent.provider,
        "cwd": session["cwd"] if session else server._default_session_cwd(),
        "project": None, "branch": "",
    })

    def fake_init_session(sid, key, agent, history, cols=80, **_kwargs):
        # The real initializer assigns an execution cwd when persisted cwd is absent.
        _kwargs["cwd"] = _kwargs.get("cwd") or server._default_session_cwd()
        server._sessions[sid] = _session(agent=agent, session_key=key, history=history, **_kwargs)

    monkeypatch.setattr(server, "_init_session", fake_init_session)

    # eager_build: this asserts the synchronous build contract (stored runtime
    # overrides reach _make_agent, info comes from _session_info). The deferred
    # default restores the same overrides via _start_agent_build off-thread.
    resp = server.handle_request(
        {"id": "1", "method": "session.resume", "params": {"session_id": "stored-session", "source": "desktop", "eager_build": True}}
    )

    assert resp["result"]["info"]["model"] == "gpt-5.4"
    assert resp["result"]["info"]["provider"] == "openai-codex"
    assert resp["result"]["info"]["project"] is None
    assert resp["result"]["info"]["cwd"]
    assert captured["model_override"] == {
        "model": "gpt-5.4",
        "provider": "openai-codex",
        "base_url": "https://custom.example/v1",
        "api_mode": "chat_completions",
    }
    assert captured["provider_override"] == "openai-codex"
    assert captured["reasoning_config_override"] == {"enabled": True, "effort": "high"}
    assert captured["service_tier_override"] == "priority"
    runtime_sid = resp["result"]["session_id"]
    assert server._sessions[runtime_sid]["model_override"] == captured["model_override"]


def test_session_resume_profile_uses_profile_db_cwd(monkeypatch, tmp_path):
    target = "stored-profile-session"
    launch_cwd = tmp_path / "launch"
    profile_cwd = tmp_path / "worker"
    profile_home = tmp_path / "profiles" / "worker"
    launch_cwd.mkdir()
    profile_cwd.mkdir()
    profile_home.mkdir(parents=True)
    captured = {}

    class ProfileDB:
        def get_session(self, _target):
            return {"id": target, "cwd": str(profile_cwd), "source": "desktop", "workspace_kind": "project"}

        def get_session_by_title(self, _target):
            return None

        def reopen_session(self, _target):
            captured["reopened"] = _target

        def get_resume_conversations(self, session_id):
            return (
                self.get_messages_as_conversation(session_id, repair_alternation=True),
                self.get_messages_as_conversation(session_id, include_ancestors=True),
            )

        def get_ancestor_display_prefix(self, _sid):
            return []

        def get_messages_as_conversation(self, _target, include_ancestors=False, repair_alternation=False, **_kwargs):
            return [{"role": "user", "content": "hello"}]

        def update_session_cwd(self, *_args):
            raise AssertionError("profile row already has cwd")

    class LaunchDB:
        def get_session(self, _target):
            return {"id": target, "cwd": str(launch_cwd)}

        def update_session_cwd(self, *_args):
            captured["launch_update"] = True

    profile_db = ProfileDB()
    launch_db = LaunchDB()

    class FakeWorker:
        def __init__(self, *_args, **_kwargs):
            pass

        def close(self):
            pass

    def fake_make_agent(sid, key, session_id=None, session_db=None, **kwargs):
        captured["agent_db"] = session_db
        return types.SimpleNamespace(model="test/model")

    monkeypatch.setenv("TERMINAL_CWD", str(launch_cwd))
    monkeypatch.setattr(server, "_profile_home", lambda _profile: profile_home)
    from oria_core_state import SessionDB as RealSessionDB
    class ProfileDBFactory(RealSessionDB):
        def __new__(cls, db_path=None):
            return profile_db
    monkeypatch.setattr("oria_core_state.SessionDB", ProfileDBFactory)
    monkeypatch.setattr(server, "_get_db", lambda: launch_db)
    monkeypatch.setattr(server, "_enable_gateway_prompts", lambda: None)
    monkeypatch.setattr(server, "_set_session_context", lambda target, cwd=None: [])
    monkeypatch.setattr(server, "_clear_session_context", lambda tokens: None)
    monkeypatch.setattr(server, "_make_agent", fake_make_agent)
    monkeypatch.setattr(server, "_SlashWorker", FakeWorker)
    monkeypatch.setattr(server, "_wire_callbacks", lambda _sid: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)
    monkeypatch.setattr(
        server,
        "_session_info",
        lambda _agent, session=None: {"cwd": session.get("cwd") if session else ""},
    )

    import tools.approval as approval

    monkeypatch.setattr(approval, "register_gateway_notify", lambda key, cb: None)
    monkeypatch.setattr(approval, "load_permanent_allowlist", lambda: None)

    try:
        # eager_build: asserts the synchronous build receives the profile's db
        # (the deferred default builds with the same db via _start_agent_build).
        resp = server.handle_request(
            {
                "id": "1",
                "method": "session.resume",
                "params": {"session_id": target, "profile": "worker", "source": "desktop", "eager_build": True},
            }
        )

        assert "error" not in resp
        sid = resp["result"]["session_id"]
        assert captured["agent_db"] is profile_db
        assert server._sessions[sid]["cwd"] == str(profile_cwd)
        assert resp["result"]["workspace_kind"] == "project"
        assert resp["result"]["cwd"] == str(profile_cwd)
        assert resp["result"]["info"]["cwd"] == str(profile_cwd)
        assert "launch_update" not in captured
    finally:
        server._sessions.clear()


def test_apply_model_switch_persist_override_false_never_persists(monkeypatch):
    # Internal callers (config sync, /moa one-shot + restore) pass
    # persist_override=False; even with persist_switch_by_default=True the
    # switch must not write config.yaml.
    import types as _types

    result = _types.SimpleNamespace(
        success=True,
        new_model="new/model",
        target_provider="nous",
        base_url="",
        api_key="key",
        api_mode="chat_completions",
        warning_message="",
        model_info=None,
        error_message="",
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **kw: result
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.resolve_persist_behavior",
        lambda *a: pytest.fail("persist_override must bypass resolve_persist_behavior"),
    )
    _patch_model_runtime_transaction(monkeypatch)
    monkeypatch.setattr(
        "oria_core_cli.model_cost_guard.expensive_model_warning",
        lambda *a, **k: None,
    )
    session = {"agent": None}

    out = server._apply_model_switch(
        "sid", session, "new/model --provider nous", persist_override=False
    )

    assert out["value"] == "new/model"
    assert session["_deferred_model_override"]["model"] == "new/model"
    assert session["model_override"] == {"model": "new/model", "provider": "nous"}


def test_ensure_session_db_row_persists_explicit_cwd(monkeypatch, tmp_path):
    """An explicitly chosen workspace is persisted as the session cwd."""
    created = []

    class _FakeDB:
        def create_session(self, key, source=None, model=None, model_config=None, parent_session_id=None, cwd=None, profile_name=None, **_kwargs):
            created.append(
                {"key": key, "source": source, "model": model, "model_config": model_config, "cwd": cwd}
            )

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")
    monkeypatch.delenv("ORIA_CORE_DESKTOP", raising=False)
    monkeypatch.delenv("ORIA_CORE_DESKTOP_TERMINAL", raising=False)

    server._ensure_session_db_row({"session_key": "k1", "cwd": str(tmp_path), "explicit_cwd": True})

    assert created == [
        {"key": "k1", "source": "tui", "model": "test-model", "model_config": None, "cwd": str(tmp_path)}
    ]


def test_ensure_session_db_row_persists_session_source(monkeypatch):
    created = []

    class _FakeDB:
        def create_session(self, key, source=None, model=None, model_config=None, parent_session_id=None, cwd=None, profile_name=None, **_kwargs):
            created.append(
                {"key": key, "source": source, "model": model, "model_config": model_config, "cwd": cwd}
            )

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")

    server._ensure_session_db_row({"session_key": "k1", "source": "tool"})

    assert created == [
        {"key": "k1", "source": "tool", "model": "test-model", "model_config": None, "cwd": None}
    ]


def test_ensure_session_db_row_records_a_terminal_workspace(monkeypatch, tmp_path):
    """A terminal session's directory IS its workspace, so the row records it.

    The user cd'd there before running hermes. Leaving it null stranded the row
    with no cwd and no git_repo_root, so the sidebar could never place the
    session under its project.
    """
    created = []

    class _FakeDB:
        def create_session(
            self, key, source=None, model=None, model_config=None,
            parent_session_id=None, cwd=None, profile_name=None, **_kwargs
        ):
            created.append(
                {"key": key, "source": source, "model": model, "model_config": model_config, "cwd": cwd}
            )

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")
    monkeypatch.delenv("ORIA_CORE_DESKTOP", raising=False)
    monkeypatch.delenv("ORIA_CORE_DESKTOP_TERMINAL", raising=False)

    server._ensure_session_db_row({"session_key": "k1", "cwd": str(tmp_path)})

    assert created == [
        {"key": "k1", "source": "tui", "model": "test-model", "model_config": None, "cwd": str(tmp_path)}
    ]


def test_ensure_session_db_row_defaults_desktop_to_no_workspace(monkeypatch, tmp_path):
    """The desktop launches from wherever the bundle was opened, so an unpicked
    cwd is an artifact — those chats stay null and group under "No workspace"."""
    created = []

    class _FakeDB:
        def create_session(
            self, key, source=None, model=None, model_config=None,
            parent_session_id=None, cwd=None, profile_name=None, **_kwargs
        ):
            created.append(
                {"key": key, "source": source, "model": model, "model_config": model_config, "cwd": cwd}
            )

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")

    server._ensure_session_db_row({"session_key": "k1", "source": "desktop", "cwd": str(tmp_path)})

    assert created == [
        {"key": "k1", "source": "desktop", "model": "test-model", "model_config": None, "cwd": None}
    ]


def test_ensure_session_db_row_persists_session_model_override(monkeypatch):
    """The session's composer pick (model + effort + fast) must own the DB row.

    Regression for the "switched to gpt-5.5, reconnect snapped back to opus"
    bug: the row was created with the global default and won the INSERT-OR-IGNORE
    race, so resume rebuilt from the global model and silently reverted the
    chat. The override model + a model_config carrying provider/reasoning/
    service_tier must be persisted so session.resume restores all three.
    """
    created = []

    class _FakeDB:
        def create_session(
            self, key, source=None, model=None, model_config=None,
            parent_session_id=None, cwd=None, profile_name=None, **_kwargs
        ):
            created.append(
                {"key": key, "model": model, "model_config": model_config, "cwd": cwd}
            )

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "global/default")

    server._ensure_session_db_row(
        {
            "session_key": "k1",
            "model_override": {"model": "openai/gpt-5.5", "provider": "openrouter"},
            "create_reasoning_override": {"effort": "high"},
            "create_service_tier_override": "priority",
        }
    )

    assert len(created) == 1
    row = created[0]
    assert row["model"] == "openai/gpt-5.5"
    assert row["model_config"]["model"] == "openai/gpt-5.5"
    assert row["model_config"]["provider"] == "openrouter"
    assert row["model_config"]["reasoning_config"] == {"effort": "high"}
    assert row["model_config"]["service_tier"] == "priority"


def test_ensure_session_db_row_no_override_uses_global(monkeypatch):
    """A chat that made no explicit pick falls back to the global model and
    writes no model_config (so it tracks the profile default)."""
    created = []

    class _FakeDB:
        def create_session(
            self, key, source=None, model=None, model_config=None,
            parent_session_id=None, cwd=None, profile_name=None, **_kwargs
        ):
            created.append({"model": model, "model_config": model_config})

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "global/default")

    server._ensure_session_db_row({"session_key": "k1", "model_override": None})

    assert created == [{"model": "global/default", "model_config": None}]


def test_config_set_model_requires_confirmation_for_expensive_model(monkeypatch):
    class _Agent:
        provider = "openrouter"
        model = "old/model"
        base_url = ""
        api_key = "sk-or"
        switched = False

        def switch_model(self, **_kwargs):
            self.switched = True

    result = types.SimpleNamespace(
        success=True,
        new_model="openai/gpt-5.5-pro",
        target_provider="openrouter",
        api_key="sk-or",
        base_url="https://openrouter.ai/api/v1",
        api_mode="chat_completions",
        warning_message="",
        model_info=types.SimpleNamespace(
            has_cost_data=lambda: True,
            cost_input=25.0,
            cost_output=125.0,
        ),
    )

    agent = _Agent()
    _patch_model_runtime_transaction(monkeypatch)
    server._sessions["sid"] = _session(agent=agent)
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
    )
    monkeypatch.setattr(server, "_restart_slash_worker", lambda sid, session: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)

    resp = server.handle_request(
        {
            "id": "1",
            "method": "config.set",
            "params": {
                "session_id": "sid",
                "key": "model",
                "value": "openai/gpt-5.5-pro --provider openrouter",
            },
        }
    )

    assert resp["result"]["confirm_required"] is True
    assert "did you mean to select openai/gpt-5.5?" in resp["result"]["confirm_message"]
    assert agent.switched is False

    confirmed = server.handle_request(
        {
            "id": "2",
            "method": "config.set",
            "params": {
                "session_id": "sid",
                "key": "model",
                "value": "openai/gpt-5.5-pro --provider openrouter",
                "confirm_expensive_model": True,
            },
        }
    )

    assert confirmed["result"]["confirm_required"] is False
    assert confirmed["result"]["value"] == "openai/gpt-5.5-pro"
    assert agent.model == "openai/gpt-5.5-pro"
    assert agent.switched is False


def test_config_set_model_global_persists(monkeypatch, tmp_path):
    import oria_core_yaml as yaml

    _patch_model_runtime_transaction(monkeypatch)
    result = types.SimpleNamespace(
        success=True,
        new_model="anthropic/claude-sonnet-4.6",
        target_provider="anthropic",
        api_key="sk-new",
        base_url="https://api.anthropic.com",
        api_mode="anthropic_messages",
        warning_message="",
    )
    seen = {}

    def _switch_model(**kwargs):
        seen.update(kwargs)
        return result

    (tmp_path / "config.yaml").write_text(
        "model:\n"
        "  default: old/model\n"
        "  provider: openrouter\n"
        "  sibling: keep\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.setattr(server, "_oria_core_home", tmp_path)
    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", _switch_model)

    # Native sessionless model writes are rejected; global transactions require
    # a session with exact profile authority and can still remain config-only.
    before = (tmp_path / "config.yaml").read_bytes()
    rejected = server.handle_request({"id": "unowned", "method": "config.set", "params": {
        "key": "model", "value": "anthropic/claude-sonnet-4.6 --global"}})
    assert rejected["error"]["code"] == 4001
    assert (tmp_path / "config.yaml").read_bytes() == before
    lazy = _session(profile_home=str(tmp_path))
    lazy["agent"] = None
    server._sessions["global-sid"] = lazy
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: pytest.fail("global config-only switch built an Agent"))

    resp = server.handle_request(
        {
            "id": "1",
            "method": "config.set",
            "params": {
                "session_id": "global-sid",
                "key": "model",
                "value": "anthropic/claude-sonnet-4.6 --provider anthropic --global",
            },
        }
    )

    assert resp["result"]["value"] == "anthropic/claude-sonnet-4.6"
    assert seen["is_global"] is True
    assert lazy["agent"] is None
    assert lazy.get("model_override") is None
    saved = yaml.safe_load((tmp_path / "config.yaml").read_text(encoding="utf-8"))
    assert saved["model"] == {
        "default": "anthropic/claude-sonnet-4.6",
        "provider": "anthropic",
        "base_url": "https://api.anthropic.com",
        "api_mode": "anthropic_messages",
        "sibling": "keep",
    }


def test_config_set_model_does_not_leak_inference_provider_env(monkeypatch):
    """A /model switch must NOT mutate process-global env vars. The desktop /
    dashboard tui_gateway backend hosts every same-profile session in one
    process; writing ORIA_CORE_INFERENCE_PROVIDER on a switch leaked the new
    provider into every other live session's next agent rebuild. The switch
    must instead record a per-session override and leave shared env untouched.

    (Was test_config_set_model_syncs_inference_provider_env, which asserted the
    leaky env-sync contract that caused the cross-session contamination bug.)
    """

    class _Agent:
        provider = "openrouter"
        model = "old/model"
        base_url = ""
        api_key = "sk-or"

        def switch_model(self, **_kwargs):
            return None

    result = types.SimpleNamespace(
        success=True,
        new_model="claude-sonnet-4.6",
        target_provider="anthropic",
        api_key="sk-ant",
        base_url="https://api.anthropic.com",
        api_mode="anthropic_messages",
        warning_message="",
    )

    session = _session(agent=_Agent())
    _patch_model_runtime_transaction(monkeypatch)
    server._sessions["sid"] = session
    monkeypatch.setenv("ORIA_CORE_INFERENCE_PROVIDER", "openrouter")
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
    )
    monkeypatch.setattr(server, "_restart_slash_worker", lambda sid, session: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)

    try:
        server.handle_request(
            {
                "id": "1",
                "method": "config.set",
                "params": {
                    "session_id": "sid",
                    "key": "model",
                    "value": "claude-sonnet-4.6 --provider anthropic",
                },
            }
        )

        # Shared process env is UNCHANGED (the contamination vector is gone).
        assert os.environ["ORIA_CORE_INFERENCE_PROVIDER"] == "openrouter"
        # The switch was recorded as a per-session override instead.
        assert session["model_override"]["provider"] == "anthropic"
        assert session["model_override"]["model"] == "claude-sonnet-4.6"
    finally:
        server._sessions.clear()


def test_config_set_model_records_per_session_override_not_env(monkeypatch):
    """Regression for #16857 via the per-session override (not env vars):
    /model must record the user's explicit provider on the session so a later
    /new (which rebuilds via _make_agent honoring model_override) honours that
    choice — WITHOUT writing process-global env vars that would leak into
    sibling sessions.

    (Was test_config_set_model_syncs_tui_provider_unconditionally.)
    """

    class _Agent:
        provider = "openrouter"
        model = "old/model"
        base_url = ""
        api_key = "sk-or"

        def switch_model(self, **_kwargs):
            return None

    result = types.SimpleNamespace(
        success=True,
        new_model="deepseek-v4-pro",
        target_provider="custom:xuanji",
        api_key="sk-xuanji",
        base_url="https://xuanji.example/v1",
        api_mode="chat_completions",
        warning_message="",
    )

    session = _session(agent=_Agent())
    _patch_model_runtime_transaction(monkeypatch)
    server._sessions["sid"] = session
    monkeypatch.delenv("ORIA_CORE_TUI_PROVIDER", raising=False)
    monkeypatch.delenv("ORIA_CORE_INFERENCE_PROVIDER", raising=False)
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
    )
    monkeypatch.setattr(server, "_restart_slash_worker", lambda sid, session: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)

    try:
        server.handle_request(
            {
                "id": "1",
                "method": "config.set",
                "params": {
                    "session_id": "sid",
                    "key": "model",
                    "value": "deepseek-v4-pro --provider custom:xuanji",
                },
            }
        )

        # No process-global env mutation.
        assert "ORIA_CORE_TUI_PROVIDER" not in os.environ
        assert "ORIA_CORE_INFERENCE_PROVIDER" not in os.environ
        # The user's explicit provider + resolved endpoint live on the session,
        # carried into the next /new rebuild by _make_agent.
        override = session["model_override"]
        assert override["provider"] == "custom:xuanji"
        assert override["model"] == "deepseek-v4-pro"
        assert override["base_url"] == "https://xuanji.example/v1"
        assert override["api_mode"] == "chat_completions"
        assert "api_key" not in override
    finally:
        server._sessions.clear()


def test_config_set_model_switches_agent_without_touching_env(monkeypatch):
    """A /model switch mutates the target session's agent in place and records
    a per-session override; it does NOT write ORIA_CORE_MODEL / ORIA_CORE_TUI_PROVIDER
    etc. into the shared process environment.

    (Was test_config_set_model_syncs_tui_provider_env.)
    """

    class Agent:
        model = "gpt-5.3-codex"
        provider = "openai-codex"
        base_url = ""
        api_key = ""
        session_id = "session-key"
        _cached_system_prompt = "Model: gpt-5.3-codex\nProvider: openai-codex"

        def switch_model(self, **kwargs):
            self.model = kwargs["new_model"]
            self.provider = kwargs["new_provider"]

        def _build_system_prompt(self, _system_message=None):
            return f"Model: {self.model}\nProvider: {self.provider}"

    class SessionDB:
        def __init__(self):
            self.model_config = None
            self.system_prompt = None
            self.messages = []

        def get_session(self, _session_id):
            return {"model_config": self.model_config}

        def update_session_meta(self, _session_id, model_config_json, _model=None):
            self.model_config = model_config_json

        def deactivate_messages_by_display_kind(self, _session_id, _display_kind):
            return 0

        def update_system_prompt(self, _session_id, system_prompt):
            self.system_prompt = system_prompt

        def append_message(self, session_id, role, content=None, **_kwargs):
            self.messages.append(
                {"session_id": session_id, "role": role, "content": content}
            )

    agent = Agent()
    _patch_model_runtime_transaction(monkeypatch)
    db = SessionDB()
    agent._session_db = db
    session = _session(agent=agent)
    server._sessions["sid"] = session
    monkeypatch.setenv("ORIA_CORE_TUI_PROVIDER", "openai-codex")
    monkeypatch.delenv("ORIA_CORE_MODEL", raising=False)
    monkeypatch.delenv("ORIA_CORE_INFERENCE_MODEL", raising=False)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda sid, session: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)

    def fake_switch_model(**kwargs):
        return types.SimpleNamespace(
            success=True,
            new_model="anthropic/claude-sonnet-4.6",
            target_provider="anthropic",
            api_key="key",
            base_url="https://api.anthropic.com",
            api_mode="anthropic_messages",
            warning_message="",
        )

    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", fake_switch_model)

    try:
        resp = server.handle_request(
            {
                "id": "1",
                "method": "config.set",
                "params": {
                    "session_id": "sid",
                    "key": "model",
                    "value": "anthropic/claude-sonnet-4.6 --provider anthropic",
                },
            }
        )

        assert resp["result"]["value"] == "anthropic/claude-sonnet-4.6"
        # Agent switched in place...
        assert agent.model == "anthropic/claude-sonnet-4.6"
        assert agent.provider == "anthropic"
        # ...override recorded on the session...
        assert session["model_override"]["model"] == "anthropic/claude-sonnet-4.6"
        assert session["model_override"]["provider"] == "anthropic"
        # ...the persisted prompt snapshot tracks the new runtime identity too.
        # Without this, the next turn restored the old system prompt from the DB:
        # API calls went to the new model, but "what model are you?" still read
        # "Model: old/model" from the stored prompt.
        assert db.system_prompt == (
            "Model: anthropic/claude-sonnet-4.6\nProvider: anthropic"
        )
        assert agent._cached_system_prompt == db.system_prompt
        assert session["history"][-1]["role"] == "user"
        assert "changed to anthropic/claude-sonnet-4.6" in session["history"][-1]["content"]
        assert db.messages[-1] == {
            "session_id": "session-key",
            "role": "user",
            "content": session["history"][-1]["content"],
        }
        # ...and the shared process env was NOT touched.
        assert os.environ["ORIA_CORE_TUI_PROVIDER"] == "openai-codex"
        assert "ORIA_CORE_MODEL" not in os.environ
        assert "ORIA_CORE_INFERENCE_MODEL" not in os.environ
    finally:
        server._sessions.clear()


def test_config_set_model_once_keeps_env_and_records_restore(monkeypatch):
    from agent.model_runtime import PreviousRuntimeHandle

    class Agent:
        model = "old/model"
        provider = "openrouter"
        base_url = "https://openrouter.ai/api/v1"
        api_key = "sk-old"
        api_mode = "chat_completions"

        def switch_model(self, **kwargs):
            self.model = kwargs["new_model"]
            self.provider = kwargs["new_provider"]
            self.api_key = kwargs["api_key"]
            self.base_url = kwargs["base_url"]
            self.api_mode = kwargs["api_mode"]

    result = types.SimpleNamespace(
        success=True,
        new_model="claude-sonnet-4.6",
        target_provider="anthropic",
        api_key="sk-ant",
        base_url="https://api.anthropic.com",
        api_mode="anthropic_messages",
        warning_message="",
    )
    seen = {}
    agent = Agent()
    handle = PreviousRuntimeHandle("opaque-test-handle", 0)
    _patch_model_runtime_transaction(monkeypatch, previous=handle)
    session = _session(agent=agent)
    server._sessions["sid"] = session
    monkeypatch.setenv("ORIA_CORE_INFERENCE_PROVIDER", "openrouter")
    monkeypatch.setenv("ORIA_CORE_MODEL", "old/model")
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model",
        lambda **kwargs: seen.update(kwargs) or result,
    )
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *args, **kwargs: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)

    try:
        resp = server.handle_request(
            {
                "id": "1",
                "method": "config.set",
                "params": {
                    "session_id": "sid",
                    "key": "model",
                    "value": "claude-sonnet-4.6 --provider anthropic --once",
                },
            }
        )

        assert resp["result"]["scope"] == "once"
        assert seen["is_global"] is False
        assert agent.model == "claude-sonnet-4.6"
        assert session["one_turn_model_restore"] is handle
        assert os.environ["ORIA_CORE_INFERENCE_PROVIDER"] == "openrouter"
        assert os.environ["ORIA_CORE_MODEL"] == "old/model"
    finally:
        server._sessions.clear()


def test_config_set_model_session_switch_clears_pending_once_restore(monkeypatch):
    class Agent:
        model = "temp/model"
        provider = "anthropic"
        base_url = "https://api.anthropic.com"
        api_key = "sk-temp"
        api_mode = "anthropic_messages"

        def switch_model(self, **kwargs):
            self.model = kwargs["new_model"]
            self.provider = kwargs["new_provider"]
            self.api_key = kwargs["api_key"]
            self.base_url = kwargs["base_url"]
            self.api_mode = kwargs["api_mode"]

    result = types.SimpleNamespace(
        success=True,
        new_model="new/model",
        target_provider="openrouter",
        api_key="sk-new",
        base_url="https://openrouter.ai/api/v1",
        api_mode="chat_completions",
        warning_message="",
    )
    _patch_model_runtime_transaction(monkeypatch)
    session = _session(agent=Agent())
    session["one_turn_model_restore"] = {"model": "old/model"}
    server._sessions["sid"] = session
    monkeypatch.setattr("oria_core_cli.model_switch.switch_model", lambda **_kwargs: result)
    monkeypatch.setattr(server, "_restart_slash_worker", lambda *args, **kwargs: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)

    try:
        resp = server.handle_request(
            {
                "id": "1",
                "method": "config.set",
                "params": {
                    "session_id": "sid",
                    "key": "model",
                    "value": "new/model --provider openrouter --session",
                },
            }
        )

        assert resp["result"]["scope"] == "session"
        assert "one_turn_model_restore" not in session
    finally:
        server._sessions.clear()


def test_session_info_reports_pending_model_switch(monkeypatch):
    """A model queued mid-turn shows as the session's model in session.info, so
    the end-of-turn settle doesn't blip the UI back to the still-live old model
    before the switch applies at the next turn start."""
    agent = types.SimpleNamespace(
        tools=[],
        model="old/model",
        provider="openai",
        base_url="https://old.example/v1",
        api_mode="chat_completions",
    )
    session = {
        "session_key": "",
        "history": [],
        "pending_model_switch": {
            "raw": "new/model --provider anthropic",
            "display_model": "new/model",
            "display_provider": "anthropic",
        },
    }

    info = server._session_info(agent, session)
    assert info["model"] == "new/model"
    assert info["provider"] == "anthropic"
    assert info["base_url"] == ""
    assert info["api_mode"] == ""

    # With nothing queued the live agent model wins, as before.
    session.pop("pending_model_switch")
    assert server._session_info(agent, session)["model"] == "old/model"



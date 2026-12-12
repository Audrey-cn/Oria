"""NewCC gateway contract regressions migrated from the legacy root suite."""
from tests.tui_gateway.newcc_migration_support import *

def test_isolated_desktop_branch_seed_failure_prevents_dispatch(monkeypatch):
    class FakeSupervisor:
        def __init__(self):
            self.frames = []

        def submit_turn(self, frame, *, on_complete=None):
            self.frames.append(frame)
            return frame["request_id"]

    append_attempts = []

    class FailingBranchDb:
        def append_messages_batch(self, *_args, **_kwargs):
            append_attempts.append(True)
            raise PermissionError("branch seed write denied")

    class DbContext:
        def __enter__(self):
            return FailingBranchDb()

        def __exit__(self, *_args):
            return False

    fake_supervisor = FakeSupervisor()
    session = _session(
        agent=None,
        agent_ready=threading.Event(),
        history=[{"role": "user", "content": "parent seed"}],
        source="desktop",
        workspace_kind="project",
        project_id="p_repo",
        parent_session_id="parent-stored",
        seeded=True,
        _explicit_workspace_identity=True,
    )
    server._sessions["branch-isolated"] = session
    monkeypatch.setattr(
        server, "_load_cfg", lambda: {"dashboard": {"turn_isolation": True}}
    )
    monkeypatch.setattr(server, "_ensure_session_db_row", lambda *_args: None)
    monkeypatch.setattr(server, "_session_db", lambda *_args: DbContext())
    monkeypatch.setattr(
        server, "_get_compute_host_supervisor", lambda _cfg=None: fake_supervisor
    )

    try:
        response = server.handle_request(
            {
                "id": "branch-submit",
                "method": "prompt.submit",
                "params": {"session_id": "branch-isolated", "text": "hello"},
            }
        )
    finally:
        server._sessions.pop("branch-isolated", None)

    assert response["error"]["code"] == 5071
    assert append_attempts == [True]
    assert "session storage could not be written" in response["error"]["message"].lower()
    assert fake_supervisor.frames == []
    assert session["running"] is False
    assert session.get("inflight_turn") is None


def test_model_session_repair_dispatches_on_long_handler_pool(monkeypatch):
    writes = []
    written = threading.Event()

    class _Transport:
        def write(self, obj):
            writes.append(obj)
            written.set()
            return True

    monkeypatch.setitem(
        server._methods,
        "model.session.repair",
        lambda rid, _params: server._ok(rid, {"status": "repaired"}),
    )

    response = server.dispatch(
        {
            "id": "repair-pool",
            "method": "model.session.repair",
            "params": {"profile": None},
        },
        _Transport(),
    )

    assert response is None
    assert written.wait(timeout=1)
    assert writes == [
        {
            "jsonrpc": "2.0",
            "id": "repair-pool",
            "result": {"status": "repaired"},
        }
    ]


def test_history_to_messages_preserves_text_tool_results():
    rows = server._history_to_messages(
        [
            {
                "role": "tool",
                "content": "plain output",
                "tool_call_id": "call_text",
                "tool_name": "terminal",
            }
        ]
    )

    assert rows == [
        {
            "role": "tool",
            "tool_call_id": "call_text",
            "name": "terminal",
            "context": "",
            "result": "plain output",
            "status": "complete",
        }
    ]


@pytest.mark.parametrize(
    ("workspace_kind", "project_id"),
    [("project", "p_stored"), ("projectless", None)],
)
def test_eager_resume_emits_stored_workspace_identity_before_session_info(
    monkeypatch, tmp_path, workspace_kind, project_id
):
    """The eager live event is built from the durable identity, not cwd inference."""
    from oria_core_state import SessionDB

    target = f"stored-{workspace_kind}"
    cwd = tmp_path / (
        "repo" if workspace_kind == "project" else Path("managed") / "work"
    )
    cwd.mkdir(parents=True)
    output_directory = (
        str(cwd.parent / "outputs") if workspace_kind == "projectless" else None
    )
    db = SessionDB(tmp_path / "state.db")
    db.create_session(
        target,
        source="desktop",
        cwd=str(cwd),
        workspace_kind=workspace_kind,
        project_id=project_id,
        projectless_output_directory=output_directory,
    )
    db.append_message(target, "user", "hello")
    emitted = []
    resolved_project_ids = []

    def project_info_for_id(value, _projects_db_path=None):
        resolved_project_ids.append(value)
        return {"id": value, "name": "Stored project", "slug": "stored-project"}

    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_enable_gateway_prompts", lambda: None)
    monkeypatch.setattr(server, "_set_session_context", lambda target, cwd=None: [])
    monkeypatch.setattr(server, "_clear_session_context", lambda tokens: None)
    monkeypatch.setattr(
        server,
        "_make_agent",
        lambda *args, **kwargs: types.SimpleNamespace(
            model="test-model", provider="test-provider", tools=[]
        ),
    )
    monkeypatch.setattr(server, "_project_info_for_id", project_info_for_id)
    if workspace_kind == "projectless":
        monkeypatch.setattr(
            server,
            "_project_info_for_cwd",
            lambda _cwd, _projects_db_path=None: (_ for _ in ()).throw(
                AssertionError("projectless event inferred a project from private cwd")
            ),
        )
    monkeypatch.setattr(server, "_register_session_cwd", lambda *args: None)
    monkeypatch.setattr(server, "_register_approval_notifiers", lambda *args: None)
    monkeypatch.setattr(server, "_wire_callbacks", lambda *args: None)
    monkeypatch.setattr(server, "_start_notification_poller", lambda *args: None)
    monkeypatch.setattr(server, "_notify_session_boundary", lambda *args: None)
    monkeypatch.setattr(server, "_schedule_mcp_late_refresh", lambda *args: None)
    monkeypatch.setattr(server, "_probe_credentials", lambda *args: None)
    monkeypatch.setattr(server, "_maybe_schedule_auto_continue", lambda *args: None)
    monkeypatch.setattr(server, "_emit", lambda *args: emitted.append(args))

    runtime_sid = None
    try:
        response = server.handle_request(
            {
                "id": "resume",
                "method": "session.resume",
                "params": {"session_id": target, "eager_build": True, "source": "desktop"},
            }
        )
        assert "error" not in response, response.get("error")
        runtime_sid = response["result"]["session_id"]
        event = next(
            item
            for item in emitted
            if item[0] == "session.info" and item[1] == runtime_sid
        )
        assert event[2]["project"] == (
            {"id": project_id, "name": "Stored project", "slug": "stored-project"}
            if workspace_kind == "project"
            else None
        )
        if workspace_kind == "project":
            assert resolved_project_ids
            assert all(value == project_id for value in resolved_project_ids)
        else:
            assert resolved_project_ids == []
    finally:
        if runtime_sid is not None:
            server._sessions.pop(runtime_sid, None)
        db.close()


def test_server_registers_model_management_methods():
    assert "model.options" in server._methods
    assert "model.set" in server._methods


def test_ensure_session_db_row_does_not_persist_unmanaged_projectless_cwd(
    monkeypatch, tmp_path
):
    """TUI/CLI compatibility keeps an implicit launch cwd out of storage."""
    created = []

    class _FakeDB:
        def create_session(self, key, **kwargs):
            created.append({"key": key, "cwd": kwargs.get("cwd")})

    monkeypatch.setattr(server, "_get_db", lambda: _FakeDB())
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")

    server._ensure_session_db_row(
        {
            "session_key": "k1",
            "source": "tui",
            "cwd": str(tmp_path),
            "workspace_kind": "projectless",
        }
    )

    assert created == [{"key": "k1", "cwd": None}]


def test_session_mode_get_and_set_are_session_scoped_without_global_config():
    from tools.approval import clear_session, is_session_yolo_enabled

    server._sessions["sid"] = _session()
    try:
        current = server.handle_request(
            {"id": "1", "method": "session.mode.get", "params": {"session_id": "sid"}}
        )
        assert current["result"]["current_mode_id"] == "default"
        assert [mode["id"] for mode in current["result"]["available_modes"]] == [
            "default",
            "accept_edits",
            "dont_ask",
        ]

        standard = server.handle_request(
            {
                "id": "2",
                "method": "session.mode.set",
                "params": {"session_id": "sid", "mode_id": "accept_edits"},
            }
        )
        assert standard["result"]["current_mode_id"] == "accept_edits"
        assert server._sessions["sid"]["permission_mode"] == "accept_edits"
        assert is_session_yolo_enabled("session-key") is False

        full = server.handle_request(
            {
                "id": "3",
                "method": "session.mode.set",
                "params": {"session_id": "sid", "mode_id": "dont_ask"},
            }
        )
        assert full["result"]["current_mode_id"] == "dont_ask"
        assert is_session_yolo_enabled("session-key") is True

        strict = server.handle_request(
            {
                "id": "4",
                "method": "session.mode.set",
                "params": {"session_id": "sid", "mode_id": "default"},
            }
        )
        assert strict["result"]["current_mode_id"] == "default"
        assert is_session_yolo_enabled("session-key") is False
    finally:
        clear_session("session-key")
        server._sessions.clear()


def test_session_mode_set_rejects_unknown_or_missing_session():
    server._sessions["sid"] = _session()
    try:
        unknown_mode = server.handle_request(
            {
                "id": "1",
                "method": "session.mode.set",
                "params": {"session_id": "sid", "mode_id": "maybe"},
            }
        )
        missing_session = server.handle_request(
            {
                "id": "2",
                "method": "session.mode.get",
                "params": {"session_id": "missing"},
            }
        )
        assert unknown_mode["error"]["code"] == 4002
        assert missing_session["error"]["code"] == 4001
    finally:
        server._sessions.clear()


def test_config_set_model_defers_without_building_lazy_agent(monkeypatch):
    """The frontend's scoped model.set keeps validated intent without building.

    Native config.set now requires an initialized default for bare model strings;
    the desktop supplies explicit inventory identity through model.set instead.
    """

    agent_ready = threading.Event()
    agent = types.SimpleNamespace(model="old/model", provider="old-provider")
    session = _session(agent=agent)
    session["agent"] = None
    session["agent_ready"] = agent_ready
    server._sessions["sid"] = session
    calls = []

    def fake_start(sid, target):
        calls.append(("start", sid))
        target["agent"] = agent
        agent_ready.set()

    def fake_apply(sid, target, raw, **kwargs):
        calls.append(("apply", sid, target.get("agent"), raw))
        return {"value": "new/model", "warning": "", "scope": "session"}

    monkeypatch.setattr(server, "_start_agent_build", fake_start)
    monkeypatch.setattr(server, "_apply_model_switch", fake_apply)
    monkeypatch.setattr("oria_core_cli.inventory.build_model_options_payload", lambda *a, **kw: {
        "providers": [{"slug": "openrouter", "models": ["new/model"]}]})

    try:
        resp = server.handle_request(
            {
                "id": "1",
                "method": "model.set",
                "params": {"profile": None, "session_id": "sid", "scope": "session",
                           "provider": "openrouter", "model": "new/model"},
            }
        )

        assert resp["result"]["model"] == "new/model"
        assert calls == [("apply", "sid", None, "new/model --provider openrouter")]
    finally:
        server._sessions.pop("sid", None)


def test_session_compress_preserves_desktop_transcript_projection(monkeypatch):
    history = [
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "call-1",
                    "function": {"name": "read_file", "arguments": '{"path":"secret.txt"}'},
                }
            ],
        },
        {"role": "tool", "tool_call_id": "call-1", "content": "complete tool output"},
    ]
    agent = types.SimpleNamespace()
    server._sessions["sid"] = _session(agent=agent, history=history)
    monkeypatch.setattr(server, "_compress_session_history", lambda *_args, **_kwargs: (0, {}))
    monkeypatch.setattr(server, "_session_info", lambda *_args: {})

    try:
        response = server.handle_request(
            {"id": "1", "method": "session.compress", "params": {"session_id": "sid"}}
        )
    finally:
        server._sessions.pop("sid", None)

    assert response["result"]["messages"] == server._history_to_messages(history)


def test_delayed_build_stop_emits_terminal_interrupted(monkeypatch):
    """A Stop accepted before agent construction still closes the visible turn."""
    emitted = []
    session = _session(running=True, _explicit_workspace_identity=True)
    session["agent"] = None
    server._sessions["sid"] = session
    monkeypatch.setattr(server, "_start_agent_build", lambda *_args: None)
    monkeypatch.setattr(server, "_wait_agent", lambda *_args: None)
    monkeypatch.setattr(
        server, "_emit", lambda event, sid, payload=None: emitted.append((event, sid, payload))
    )

    try:
        response = server._methods["session.interrupt"](
            "delayed-build-stop", {"session_id": "sid"}
        )
    finally:
        server._sessions.pop("sid", None)

    assert response.get("result", {}).get("status") == "interrupted", response
    assert session["running"] is False
    assert ("message.complete", "sid", {"text": "", "status": "interrupted"}) in emitted


def test_dead_thread_stop_emits_terminal_interrupted(monkeypatch):
    """A stale running flag cannot leave the renderer waiting after Stop."""
    emitted = []
    interrupted = []

    class _DeadThread:
        def is_alive(self):
            return False

    session = _session(
        agent=types.SimpleNamespace(interrupt=lambda: interrupted.append(True)),
        running=True,
        _explicit_workspace_identity=True,
        _run_thread=_DeadThread(),
    )
    server._sessions["sid"] = session
    monkeypatch.setattr(
        server, "_emit", lambda event, sid, payload=None: emitted.append((event, sid, payload))
    )

    try:
        response = server._methods["session.interrupt"](
            "dead-thread-stop", {"session_id": "sid"}
        )
    finally:
        server._sessions.pop("sid", None)

    assert interrupted == [True]
    assert response["result"]["status"] == "interrupted"
    assert session["running"] is False
    assert ("message.complete", "sid", {"text": "", "status": "interrupted"}) in emitted


def test_session_create_empty_live_queue_lists_without_persisting_row(monkeypatch, tmp_path):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_emit", lambda *a, **kw: None)
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: None)

    created = server.handle_request(
        {"id": "create", "method": "session.create", "params": {"cols": 80}}
    )
    live_session_id = created["result"]["session_id"]
    stored_session_id = created["result"]["stored_session_id"]
    assert db.get_session(stored_session_id) is None

    listed = server.handle_request(
        {
            "id": "queue",
            "method": "session.queue.list",
            "params": {"session_id": live_session_id},
        }
    )

    assert listed["result"]["queue"] == {
        "stored_session_id": stored_session_id,
        "profile": "default",
        "state": "active",
        "revision": 0,
        "pause_reason": None,
        "items": [],
    }
    assert db.get_session(stored_session_id) is None

    server._sessions.pop(live_session_id, None)


def test_session_create_exposes_explicit_project_as_public_workspace(monkeypatch, tmp_path):
    from oria_core_cli import projects_db as pdb

    with pdb.connect_closing() as conn:
        project_id = pdb.create_project(
            conn, name="Project", folders=[str(tmp_path)], primary_path=str(tmp_path)
        )
    monkeypatch.setattr(server, "_get_db", lambda: None)
    monkeypatch.setattr(server, "_emit", lambda *a, **kw: None)
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: None)

    resp = server.handle_request(
        {
            "id": "1",
            "method": "session.create",
            "params": {
                "cols": 80,
                "cwd": str(tmp_path),
                "project_id": project_id,
                "source": "desktop",
                "workspace_kind": "project",
            },
        }
    )

    assert resp["result"]["workspace_kind"] == "project"
    assert resp["result"]["cwd"] == str(tmp_path)
    assert resp["result"]["project_id"] == project_id
    assert resp["result"]["info"]["cwd"] == str(tmp_path)

    server._sessions.pop(resp["result"]["session_id"], None)


def test_desktop_workspace_create_requires_explicit_valid_identity(monkeypatch, tmp_path):
    """Renderer callers cannot turn a path into a project without a stored ID."""
    from oria_core_cli import projects_db as pdb

    repo = tmp_path / "repo"
    other = tmp_path / "other"
    repo.mkdir()
    other.mkdir()
    with pdb.connect_closing() as conn:
        project_id = pdb.create_project(
            conn, name="Project", folders=[str(repo)], primary_path=str(repo)
        )
    monkeypatch.setattr(server, "_get_db", lambda: None)
    monkeypatch.setattr(server, "_emit", lambda *a, **kw: None)
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: None)

    missing_id = server.handle_request(
        {
            "id": "missing-id",
            "method": "session.create",
            "params": {"source": "desktop", "workspace_kind": "project", "cwd": str(repo)},
        }
    )
    mismatch = server.handle_request(
        {
            "id": "mismatch",
            "method": "session.create",
            "params": {
                "source": "desktop",
                "workspace_kind": "project",
                "project_id": project_id,
                "cwd": str(other),
            },
        }
    )
    supplied_projectless_cwd = server.handle_request(
        {
            "id": "projectless-cwd",
            "method": "session.create",
            "params": {
                "source": "desktop",
                "workspace_kind": "projectless",
                "cwd": str(repo),
            },
        }
    )
    supplied_projectless_id = server.handle_request(
        {
            "id": "projectless-id",
            "method": "session.create",
            "params": {
                "source": "desktop",
                "workspace_kind": "projectless",
                "project_id": project_id,
            },
        }
    )

    assert missing_id["error"]["code"] == 4006
    assert mismatch["error"]["code"] == 4006
    assert supplied_projectless_cwd["error"]["code"] == 4006
    assert supplied_projectless_id["error"]["code"] == 4006


@pytest.mark.parametrize("workspace_kind", ["project", "projectless"])
@pytest.mark.parametrize("failure", ["unavailable", "open", "write"])
@pytest.mark.parametrize("turn_isolation", [False, True])
def test_explicit_desktop_first_prompt_fails_closed_when_storage_fails(
    monkeypatch, tmp_path, workspace_kind, failure, turn_isolation
):
    """No explicit Desktop turn starts unless its durable row can be written."""
    from oria_core_cli import projects_db as pdb

    managed_root = tmp_path / "managed"
    repo = tmp_path / "repo"
    repo.mkdir()
    profile_home = tmp_path / "profiles" / "work"
    profile = "work" if failure == "open" else None
    project_db_path = None
    if profile is not None:
        profile_home.mkdir(parents=True)
        project_db_path = profile_home / "projects.db"
        monkeypatch.setattr(
            server, "_profile_home", lambda name: profile_home if name == "work" else None
        )

    create_params = {
        "source": "desktop",
        "workspace_kind": workspace_kind,
        **({"profile": profile} if profile is not None else {}),
    }
    if workspace_kind == "project":
        with pdb.connect_closing(project_db_path) as conn:
            project_id = pdb.create_project(
                conn, name="Project", folders=[str(repo)], primary_path=str(repo)
            )
        create_params.update({"project_id": project_id, "cwd": str(repo)})
    else:
        monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(managed_root))

    start_agent = Mock()
    compute_host_frames = []

    class FakeSupervisor:
        def submit_turn(self, frame, *, on_complete=None):
            compute_host_frames.append(frame)
            return frame["request_id"]

    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")
    monkeypatch.setattr(server, "_ensure_active_session_slot", lambda *args: None)
    monkeypatch.setattr(server, "_start_agent_build", start_agent)
    monkeypatch.setattr(
        server,
        "_load_cfg",
        lambda: {"dashboard": {"turn_isolation": turn_isolation}},
    )
    monkeypatch.setattr(
        server, "_get_compute_host_supervisor", lambda _cfg=None: FakeSupervisor()
    )

    created = server.handle_request(
        {"id": "create", "method": "session.create", "params": create_params}
    )
    assert "error" not in created
    sid = created["result"]["session_id"]

    if failure == "unavailable":
        monkeypatch.setattr(server, "_get_db", lambda: None)
    elif failure == "open":
        def fail_open(*args, **kwargs):
            raise PermissionError("state.db open denied")

        monkeypatch.setattr("oria_core_state_registry.acquire", fail_open)
    else:
        class FailingDB:
            def create_session(self, *args, **kwargs):
                raise PermissionError("state.db write denied")

        monkeypatch.setattr(server, "_get_db", lambda: FailingDB())

    try:
        response = server.handle_request(
            {
                "id": "prompt",
                "method": "prompt.submit",
                "params": {"session_id": sid, "text": "hello"},
            }
        )

        assert response["error"]["code"] == 5071
        assert "session storage could not be written" in response["error"]["message"].lower()
        assert start_agent.call_count == 0
        live = server._sessions[sid]
        assert live["agent"] is None
        assert live["running"] is False
        assert live["inflight_turn"] is None
        assert live["history"] == []
        assert compute_host_frames == []
    finally:
        server._sessions.pop(sid, None)


def test_external_gateway_session_create_requires_explicit_identity_despite_source_spoof(
    monkeypatch,
):
    monkeypatch.setattr(server, "_managed_worktree_secret", "test-desktop-launch-context")

    class ExternalTransport:
        def write(self, _obj):
            return True

        def close(self):
            return None

    created = []
    monkeypatch.setattr(server, "_schedule_agent_build", lambda *_args: None)
    monkeypatch.setattr(server, "_schedule_session_cap_enforcement", lambda: None)
    for source in ("desktop", "tui", "cli"):
        response = server.dispatch(
            {
                "id": f"external-{source}",
                "method": "session.create",
                "params": {"source": source},
            },
            ExternalTransport(),
        )
        assert response["error"]["code"] == 4006, source

    # A real stdio TUI/CLI call keeps its historical omitted-identity contract.
    monkeypatch.setattr(server, "_managed_worktree_secret", None)
    internal = server.dispatch(
        {"id": "internal-tui", "method": "session.create", "params": {}}
    )
    assert "error" not in internal
    created.append(internal["result"]["session_id"])
    for sid in created:
        server._sessions.pop(sid, None)


@pytest.mark.parametrize(
    ("injected", "signing_secret", "expected_accept"),
    [
        ("electron-main-owned-value", "electron-main-owned-value", True),
        (None, "stale-profile-value", False),
    ],
)
def test_gateway_consumes_parent_worktree_secret_without_environment_leak(
    tmp_path, injected, signing_secret, expected_accept
):
    oria_core_home = tmp_path / "hermes-home"
    oria_core_home.mkdir()
    (oria_core_home / ".env").write_text(
        "ORIA_CORE_DESKTOP_WORKTREE_SECRET=stale-profile-value\n",
        encoding="utf-8",
    )
    env = {
        **os.environ,
        "ORIA_CORE_HOME": str(oria_core_home),
        "ORIA_CORE_SKIP_UPDATE_CHECK": "1",
    }
    if injected is None:
        env.pop("ORIA_CORE_DESKTOP_WORKTREE_SECRET", None)
    else:
        env["ORIA_CORE_DESKTOP_WORKTREE_SECRET"] = injected
    signing_secret_literal = repr(signing_secret)
    expected_accept_literal = repr(expected_accept)
    probe = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import base64,hashlib,hmac,json,os,time; from pathlib import Path; "
                "import tui_gateway.server as s; "
                "p={'version':1,'nonce':'parent-only-nonce','expiresAt':int(time.time()*1000)+30000,"
                "'profile':None,'projectId':'p_repo','cwd':'/tmp','gitCommonDir':'/tmp'}; "
                f"sig=base64.urlsafe_b64encode(hmac.new({signing_secret_literal}.encode(),"
                "json.dumps(p,ensure_ascii=False,separators=(',',':')).encode(),hashlib.sha256).digest())"
                ".rstrip(b'=').decode(); p['signature']=sig; accepted=True; "
                "\ntry: s._consume_managed_worktree_authorization(p,profile=None,project_id='p_repo',"
                "cwd=Path('/tmp'),git_common_dir=Path('/tmp'))\n"
                "except ValueError: accepted=False\n"
                "raise SystemExit(0 if 'ORIA_CORE_DESKTOP_WORKTREE_SECRET' not in os.environ "
                f"and accepted is {expected_accept_literal} else 23)"
            ),
        ],
        cwd=Path(__file__).resolve().parents[2],
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=20,
        check=False,
    )
    assert probe.returncode == 0


def test_main_owned_managed_worktree_authorization_is_exact_and_single_use(
    monkeypatch, tmp_path
):
    """A renderer flag cannot widen a project; only one exact main token can."""
    from oria_core_cli import projects_db as pdb

    def init_repo(path: Path, marker: str) -> None:
        path.mkdir()
        subprocess.run(["git", "init", "-q", str(path)], check=True)
        subprocess.run(
            ["git", "-C", str(path), "config", "user.email", "test@example.com"],
            check=True,
        )
        subprocess.run(
            ["git", "-C", str(path), "config", "user.name", "Test User"],
            check=True,
        )
        (path / "README.md").write_text(marker, encoding="utf-8")
        subprocess.run(["git", "-C", str(path), "add", "README.md"], check=True)
        subprocess.run(
            ["git", "-C", str(path), "commit", "-q", "-m", "initial"], check=True
        )

    repo = tmp_path / "repo"
    unrelated = tmp_path / "unrelated"
    worktree = tmp_path / "managed-worktree"
    non_git = tmp_path / "plain-directory"
    missing = tmp_path / "missing-directory"
    init_repo(repo, "main")
    init_repo(unrelated, "other")
    non_git.mkdir()
    subprocess.run(
        ["git", "-C", str(repo), "worktree", "add", "-q", "-b", "managed", str(worktree)],
        check=True,
    )
    oria_core_home = tmp_path / "hermes-home"
    secret = "test-main-owned-worktree-secret"
    monkeypatch.setattr(server, "_oria_core_home", oria_core_home)
    monkeypatch.setattr(server, "_managed_worktree_secret", secret)
    with pdb.connect_closing(oria_core_home / "projects.db") as conn:
        project_id = pdb.create_project(
            conn, name="Project", folders=[str(repo)], primary_path=str(repo)
        )
        unrelated_id = pdb.create_project(
            conn,
            name="Unrelated",
            folders=[str(unrelated)],
            primary_path=str(unrelated),
        )

    monkeypatch.setattr(server, "_get_db", lambda: None)
    monkeypatch.setattr(server, "_emit", lambda *args, **kwargs: None)
    monkeypatch.setattr(server, "_start_agent_build", lambda *args, **kwargs: None)

    def authorization(
        *,
        selected_project_id=project_id,
        cwd=worktree,
        profile=None,
        git_common_dir=None,
        nonce="one-use-nonce",
    ):
        common = Path(
            git_common_dir
            or subprocess.check_output(
                [
                    "git",
                    "-C",
                    str(worktree),
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-common-dir",
                ],
                text=True,
            ).strip()
        ).resolve()
        payload = {
            "version": 1,
            "nonce": nonce,
            "expiresAt": int(time.time() * 1000) + 30_000,
            "profile": profile,
            "projectId": selected_project_id,
            "cwd": str(Path(cwd).resolve()),
            "gitCommonDir": str(common),
        }
        canonical = json.dumps(
            payload, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        payload["signature"] = base64.urlsafe_b64encode(
            hmac.new(secret.encode("utf-8"), canonical, hashlib.sha256).digest()
        ).rstrip(b"=").decode("ascii")
        return payload

    def create(
        rid,
        *,
        selected_project_id=project_id,
        cwd=worktree,
        profile=None,
        auth=None,
        legacy_trusted=False,
        source="desktop",
    ):
        params = {
            "source": source,
            "workspace_kind": "project",
            "project_id": selected_project_id,
            "cwd": str(cwd),
        }
        if profile:
            params["profile"] = profile
        if auth is not None:
            params["managed_worktree_authorization"] = auth
        if legacy_trusted:
            params["trusted_managed_worktree"] = True
        return server.handle_request(
            {"id": rid, "method": "session.create", "params": params}
        )

    token = authorization()
    accepted = create("accepted", auth=token)
    assert "error" not in accepted
    sid = accepted["result"]["session_id"]
    try:
        cases = {
            "replay": create("replay", auth=token),
            "legacy-flag": create("legacy-flag", legacy_trusted=True),
            "source-spoof": create(
                "source-spoof", legacy_trusted=True, source="tui"
            ),
            "forged": create(
                "forged", auth={**authorization(nonce="forged"), "signature": "forged"}
            ),
            "wrong-path": create(
                "wrong-path",
                cwd=unrelated,
                auth=authorization(nonce="wrong-path"),
            ),
            "wrong-project": create(
                "wrong-project",
                selected_project_id=unrelated_id,
                auth=authorization(nonce="wrong-project"),
            ),
            "wrong-common-dir": create(
                "wrong-common-dir",
                auth=authorization(
                    git_common_dir=unrelated / ".git",
                    nonce="wrong-common-dir",
                ),
            ),
            "named-launch-profile": create(
                "wrong-profile",
                auth=authorization(profile="launch", nonce="wrong-profile"),
            ),
            "missing": create(
                "missing",
                cwd=missing,
                auth=authorization(cwd=missing, nonce="missing"),
            ),
            "non-git": create(
                "non-git",
                cwd=non_git,
                auth=authorization(cwd=non_git, nonce="non-git"),
            ),
        }
        for rid, rejected in cases.items():
            assert rejected["error"]["code"] == (4000 if rid in {"legacy-flag", "source-spoof"} else 4006), rid

        # The renderer still has the narrow authority to select an exact stored
        # project root; no capability is needed and no wider path is accepted.
        exact = create("exact-project-root", cwd=repo)
        assert "error" not in exact
        server._sessions.pop(exact["result"]["session_id"], None)
    finally:
        server._sessions.pop(sid, None)


def test_managed_projectless_session_persists_private_cwd_and_resumes_publicly(monkeypatch, tmp_path):
    """Recent sessions retain their isolated execution path without exposing it."""
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    managed_root = tmp_path / "managed"
    monkeypatch.setenv("NEW_CC_PROJECTLESS_ROOT", str(managed_root))
    monkeypatch.setattr(server, "_get_db", lambda: db)
    monkeypatch.setattr(server, "_emit", lambda *a, **kw: None)
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: None)
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")
    created = None
    try:
        created = server.handle_request(
            {
                "id": "create",
                "method": "session.create",
                "params": {"source": "desktop", "workspace_kind": "projectless"},
            }
        )["result"]
        live = server._sessions[created["session_id"]]
        server._ensure_session_db_row(live)
        stored = db.get_session(created["stored_session_id"])

        assert stored["workspace_kind"] == "projectless"
        assert stored["project_id"] is None
        assert stored["cwd"] == created["info"]["cwd"]
        assert stored["projectless_output_directory"] == str(
            Path(created["info"]["cwd"]).parent / "outputs"
        )

        listed = server.handle_request(
            {"id": "list", "method": "session.list", "params": {}}
        )["result"]["sessions"]
        item = next(row for row in listed if row["id"] == created["stored_session_id"])
        assert item["workspace_kind"] == "projectless"
        assert item["project_id"] is None
        assert item["cwd"] is None

        resumed = server.handle_request(
            {
                "id": "resume",
                "method": "session.resume",
                "params": {"session_id": created["stored_session_id"]},
            }
        )["result"]
        assert resumed["workspace_kind"] == "projectless"
        assert resumed["project_id"] is None
        assert resumed["cwd"] is None
        assert resumed["info"]["cwd"] == stored["cwd"]
    finally:
        if created is not None:
            for sid, session in list(server._sessions.items()):
                if session.get("session_key") == created["stored_session_id"]:
                    server._sessions.pop(sid, None)
        db.close()


def test_session_list_projects_late_legacy_workspace_writer_rows(monkeypatch, tmp_path):
    """A long-running new gateway tolerates rows inserted by an older CLI."""
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    repo = tmp_path / "legacy-repo"
    repo.mkdir()
    db._conn.executemany(
        """INSERT INTO sessions (
               id, source, started_at, cwd, git_repo_root, workspace_kind
           ) VALUES (?, ?, ?, ?, ?, NULL)""",
        (
            ("late-legacy-home", "cli", 2.0, str(Path.home()), None),
            ("late-legacy-repo", "cli", 1.0, str(repo), str(repo)),
        ),
    )
    db._conn.commit()
    monkeypatch.setattr(server, "_get_db", lambda: db)

    try:
        response = server.handle_request(
            {"id": "late-legacy-list", "method": "session.list", "params": {}}
        )
        sessions = {row["id"]: row for row in response["result"]["sessions"]}

        assert sessions["late-legacy-home"]["workspace_kind"] == "projectless"
        assert sessions["late-legacy-home"]["project_id"] is None
        assert sessions["late-legacy-home"]["cwd"] is None
        assert sessions["late-legacy-repo"]["workspace_kind"] == "project"
        assert sessions["late-legacy-repo"]["project_id"] == str(repo)
        assert sessions["late-legacy-repo"]["cwd"] == str(repo)
    finally:
        db.close()


def test_session_metadata_update_renames_and_pins_inactive_row(monkeypatch, tmp_path):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("saved-1", source="desktop", cwd=str(tmp_path))
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        updated = server.handle_request(
            {
                "id": "metadata-update",
                "method": "session.metadata.update",
                "params": {
                    "session_id": "saved-1",
                    "title": "Pinned title",
                    "pinned": True,
                },
            }
        )

        assert updated["result"]["session"] == {
            "id": "saved-1",
            "title": "Pinned title",
            "pinned": True,
        }
        listed = server.handle_request(
            {"id": "metadata-list", "method": "session.list", "params": {}}
        )
        assert listed["result"]["sessions"][0]["pinned"] is True
    finally:
        db.close()


def test_session_metadata_update_rolls_back_title_when_pin_write_fails(monkeypatch, tmp_path):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("saved-1", source="desktop")
    db.set_session_title("saved-1", "Before")
    db._conn.execute(
        """
        CREATE TRIGGER reject_pin BEFORE UPDATE OF pinned ON sessions
        WHEN NEW.pinned = 1
        BEGIN
          SELECT RAISE(ABORT, 'pin write rejected');
        END
        """
    )
    db._conn.commit()
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        response = server.handle_request(
            {
                "id": "atomic-metadata",
                "method": "session.metadata.update",
                "params": {
                    "session_id": "saved-1",
                    "title": "After",
                    "pinned": True,
                },
            }
        )

        assert response["error"]["code"] == 5036
        assert db.get_session("saved-1")["title"] == "Before"
        assert db.get_session("saved-1")["pinned"] == 0
    finally:
        db.close()


@pytest.mark.parametrize(
    "params",
    [
        {"session_id": "saved-1"},
        {"session_id": "saved-1", "title": ""},
        {"session_id": "saved-1", "pinned": "true"},
        {"session_id": "saved-1", "title": "ok", "unexpected": True},
        {"session_id": "saved-1", "title": "x" * 101},
    ],
)
def test_session_metadata_update_rejects_invalid_patch(monkeypatch, tmp_path, params):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("saved-1", source="desktop")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        response = server.handle_request(
            {"id": "invalid-metadata", "method": "session.metadata.update", "params": params}
        )
        assert response["error"]["code"] == (4000 if "unexpected" in params else 4006)
        assert db.get_session("saved-1")["title"] is None
        assert db.get_session("saved-1")["pinned"] == 0
    finally:
        db.close()


def test_session_metadata_update_rejects_duplicate_and_unknown_title(monkeypatch, tmp_path):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session("saved-1", source="desktop")
    db.create_session("saved-2", source="desktop")
    db.set_session_title("saved-2", "Already used")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        duplicate = server.handle_request(
            {
                "id": "duplicate-title",
                "method": "session.metadata.update",
                "params": {"session_id": "saved-1", "title": "Already used"},
            }
        )
        unknown = server.handle_request(
            {
                "id": "unknown-session",
                "method": "session.metadata.update",
                "params": {"session_id": "missing", "title": "New title"},
            }
        )
        assert duplicate["error"]["code"] == 4006
        assert unknown["error"]["code"] == 4007
    finally:
        db.close()


def test_session_export_returns_allowlisted_ordered_history(monkeypatch, tmp_path):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    db.create_session(
        "saved-1",
        source="desktop",
        cwd=str(tmp_path),
        model_config={"api_key": "must-not-export", "base_url": "https://secret.invalid"},
    )
    db.set_session_title("saved-1", "Export me")
    db.set_session_pinned("saved-1", True)
    db.append_message(
        "saved-1",
        role="user",
        content="run it",
        timestamp=1_786_407_600,
        display_metadata={
            "reactions": [{"emoji": "👍", "author": "agent", "at": 1_786_407_610}]
        },
    )
    db.append_message(
        "saved-1",
        role="assistant",
        content="",
        tool_calls=[
            {
                "id": "call-1",
                "function": {
                    "name": "terminal",
                    "arguments": json.dumps({"command": "pwd"}),
                },
            }
        ],
    )
    db.append_message(
        "saved-1", role="tool", content="/tmp/project", tool_call_id="call-1"
    )
    db.append_message("saved-1", role="assistant", content="done")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        response = server.handle_request(
            {
                "id": "export-session",
                "method": "session.export",
                "params": {"session_id": "saved-1"},
            }
        )
        exported = response["result"]["export"]
        assert exported["schema_version"] == 1
        assert exported["session"] == {
            "id": "saved-1",
            "title": "Export me",
            "cwd": str(tmp_path),
            "profile": server._current_profile_name(),
            "source": "desktop",
            "started_at": db.get_session("saved-1")["started_at"],
            "updated_at": db.get_session("saved-1")["last_activity_at"]
            or db.get_session("saved-1")["started_at"],
            "archived": False,
            "pinned": True,
        }
        assert [message["role"] for message in exported["messages"]] == [
            "user",
            "tool",
            "assistant",
        ]
        assert exported["messages"][0] == {
            "role": "user",
            "text": "run it",
            "timestamp": 1_786_407_600,
            "row_id": exported["messages"][0]["row_id"],
            "display_metadata": {
                "reactions": [{"emoji": "👍", "author": "agent", "at": 1_786_407_610}]
            },
        }
        assert exported["messages"][1]["args"] == {"command": "pwd"}
        serialized = json.dumps(exported)
        assert "must-not-export" not in serialized
        assert "secret.invalid" not in serialized
    finally:
        db.close()


def test_session_export_rejects_unknown_session(monkeypatch, tmp_path):
    from oria_core_state import SessionDB

    db = SessionDB(tmp_path / "state.db")
    monkeypatch.setattr(server, "_get_db", lambda: db)
    try:
        response = server.handle_request(
            {
                "id": "missing-export",
                "method": "session.export",
                "params": {"session_id": "missing"},
            }
        )
        assert response["error"]["code"] == 4007
    finally:
        db.close()


def test_session_archive_requires_identity_and_defaults_to_archived(monkeypatch):
    called: list[tuple[str, bool]] = []

    class _DB:
        def set_session_archived(self, sid, archived):
            called.append((sid, archived))
            return True

    monkeypatch.setattr(server, "_get_db", lambda: _DB())

    missing_id = server.handle_request(
        {"id": "1", "method": "session.archive", "params": {"archived": True}}
    )
    missing_flag = server.handle_request(
        {"id": "2", "method": "session.archive", "params": {"session_id": "one"}}
    )
    string_flag = server.handle_request(
        {
            "id": "3",
            "method": "session.archive",
            "params": {"session_id": "one", "archived": "true"},
        }
    )

    assert missing_id["error"]["code"] == 4006
    assert missing_flag["result"] == {"session_key": "one", "archived": True}
    assert string_flag["result"] == {"session_key": "one", "archived": True}
    assert called == [("one", True), ("one", True)]


def test_session_archive_round_trips_archive_and_restore(monkeypatch):
    called: list[tuple[str, bool]] = []

    class _DB:
        def set_session_archived(self, sid, archived):
            called.append((sid, archived))
            return True

    monkeypatch.setattr(server, "_get_db", lambda: _DB())

    archived = server.handle_request(
        {
            "id": "1",
            "method": "session.archive",
            "params": {"session_key": "one", "archived": True},
        }
    )
    restored = server.handle_request(
        {
            "id": "2",
            "method": "session.archive",
            "params": {"session_key": "one", "archived": False},
        }
    )

    assert archived["result"] == {"session_key": "one", "archived": True}
    assert restored["result"] == {"session_key": "one", "archived": False}
    assert called == [("one", True), ("one", False)]


def test_session_archive_returns_not_found(monkeypatch):
    class _DB:
        def resolve_session_id(self, target):
            return None

        def set_session_archived(self, sid, archived):
            return False

    monkeypatch.setattr(server, "_get_db", lambda: _DB())

    resp = server.handle_request(
        {
            "id": "1",
            "method": "session.archive",
            "params": {"session_id": "ghost", "archived": True},
        }
    )

    assert resp["error"]["code"] == 4001


def test_semantic_archive_search_uses_profile_db_and_bounded_query(monkeypatch):
    from oria_core_cli import profiles

    calls = []

    class _DB:
        def search_semantic_archives(self, query, limit=20):
            calls.append((query, limit))
            return [{
                "archive_id": "archive-work",
                "logical_session_id": "stored-work",
                "searchable_text": "provider migration decision",
                "generated_at": 1234.0,
            }]

    monkeypatch.setattr(server, "_profile_db", _profile_db_stub("work", _DB()))
    monkeypatch.setattr(profiles, "profile_exists", lambda profile: profile == "work")
    response = server.handle_request({
        "id": "search-1",
        "method": "session.semantic_archive.search",
        "params": {"profile": "work", "query": "provider migration", "limit": 500},
    })

    assert calls == [("provider migration", 500)]
    assert response["result"]["matches"][0]["logical_session_id"] == "stored-work"


def test_semantic_archive_search_passes_exact_candidate_ids_before_limit(monkeypatch):
    calls = []

    class _DB:
        def search_semantic_archives(self, query, limit=20, session_ids=None):
            calls.append((query, limit, session_ids))
            return [{
                "archive_id": "archive-candidate",
                "logical_session_id": "stored-candidate",
                "searchable_text": "provider migration candidate",
                "generated_at": 1.0,
            }]

    monkeypatch.setattr(server, "_profile_db", _profile_db_stub(None, _DB()))
    response = server.handle_request({
        "id": "search-candidates",
        "method": "session.semantic_archive.search",
        "params": {
            "query": "provider migration",
            "limit": 1,
            "session_ids": ["stored-candidate"],
        },
    })

    assert calls == [("provider migration", 1, ["stored-candidate"])]
    assert response["result"]["matches"] == [{
        "archive_id": "archive-candidate",
        "logical_session_id": "stored-candidate",
        "searchable_text": "provider migration candidate",
        "generated_at": 1.0,
    }]


def test_semantic_archive_search_rejects_unknown_profile_without_launch_db(monkeypatch):
    from oria_core_cli import profiles

    calls = []

    class _LaunchDB:
        def search_semantic_archives(self, query, limit=20):
            calls.append((query, limit))
            return [{"logical_session_id": "launch-session"}]

    monkeypatch.setattr(server, "_profile_home", lambda _profile: None)
    monkeypatch.setattr(server, "_get_db", lambda: _LaunchDB())
    monkeypatch.setattr(profiles, "profile_exists", lambda _profile: False)
    response = server.handle_request({
        "id": "search-missing-profile",
        "method": "session.semantic_archive.search",
        "params": {"profile": "missing-profile", "query": "provider migration"},
    })

    assert response.get("error", {}).get("code") == 4006
    assert calls == []


@pytest.mark.parametrize(
    "params",
    [
        {"query": "   "},
        {"query": "provider migration", "limit": 0},
        {"query": "provider migration", "limit": 501},
        {"query": "provider migration", "session_ids": []},
        {"query": "provider migration", "session_ids": ["stored", "stored"]},
        {"query": "provider migration", "session_ids": ["   "]},
        {
            "query": "provider migration",
            "session_ids": [f"stored-{index}" for index in range(501)],
        },
        {"query": "provider migration", "unexpected": True},
    ],
)
def test_semantic_archive_search_rejects_invalid_params_without_database(monkeypatch, params):
    calls = []

    class _DB:
        def search_semantic_archives(self, query, limit=20):
            calls.append((query, limit))
            return []

    monkeypatch.setattr(server, "_profile_db", _profile_db_stub(None, _DB()))
    response = server.handle_request({
        "id": "search-invalid",
        "method": "session.semantic_archive.search",
        "params": params,
    })

    assert response["error"]["code"] == (4000 if "unexpected" in params else 4006)
    assert calls == []



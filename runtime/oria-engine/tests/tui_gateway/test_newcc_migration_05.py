"""NewCC gateway contract regressions migrated from the legacy root suite."""
from tests.tui_gateway.newcc_migration_support import *

def test_interrupt_drops_queued_prompt_for_session():
    """Stop clears only the pre-migration in-memory compatibility queue."""
    calls = {"interrupted": False}

    class _LiveThread:
        def is_alive(self):
            return True

    session = _session(
        agent=types.SimpleNamespace(
            interrupt=lambda: calls.__setitem__("interrupted", True)
        ),
        running=True,
        queued_prompt={"text": "next prompt", "transport": None},
        queued_prompts=[{"text": "later prompt", "image_paths": ["/tmp/later.png"], "transport": None}],
        _run_thread=_LiveThread(),
    )
    server._sessions["sid"] = session

    try:
        resp = server.handle_request(
            {"id": "1", "method": "session.interrupt", "params": {"session_id": "sid"}}
        )

        assert resp.get("result"), f"got error: {resp.get('error')}"
        assert calls["interrupted"] is True
        assert session.get("queued_prompt") is None
        assert session.get("queued_prompts") is None
    finally:
        server._sessions.pop("sid", None)


def test_session_create_lazy_info_reports_desktop_contract(monkeypatch):
    """The lazy session.create info payload must carry desktop_contract, else
    the desktop GUI reads it as undefined and falsely warns "Backend out of
    date" on every launch even against a current backend."""

    class _FakeWorker:
        def __init__(self, key, model, profile_home=None):
            self.key = key

        def close(self):
            return None

    monkeypatch.setattr(server, "_SlashWorker", _FakeWorker)
    monkeypatch.setattr(server, "_get_db", lambda: None)
    monkeypatch.setattr(server, "_emit", lambda *a, **kw: None)
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: None)

    resp = server.handle_request(
        {"id": "1", "method": "session.create", "params": {"cols": 80, "workspace_kind": "projectless"}}
    )
    info = resp["result"]["info"]

    assert info["desktop_contract"] == server.DESKTOP_BACKEND_CONTRACT
    assert resp["result"]["workspace_kind"] == "projectless"
    assert resp["result"]["cwd"] is None
    assert info["cwd"]

    server._sessions.pop(resp["result"]["session_id"], None)


def test_session_list_honors_params_profile_opens_profile_db(monkeypatch, tmp_path):
    """Issue #62503: session.list must read the profile's state.db, not launch."""
    profile_home = tmp_path / "profiles" / "mlperf"
    profile_home.mkdir(parents=True)
    (profile_home / "state.db").write_bytes(b"")
    seen: dict = {}

    class LaunchDB:
        def list_sessions_rich(self, **kwargs):
            seen["launch"] = True
            return [{"id": "launch-1", "source": "tui", "title": "L"}]

    class ProfileDB:
        def __init__(self, db_path=None):
            seen["db_path"] = db_path

        def list_sessions_rich(self, **kwargs):
            seen["profile"] = True
            return [
                {
                    "id": "ml-1",
                    "source": "tui",
                    "title": "M",
                    "preview": "",
                    "started_at": 1,
                    "message_count": 1,
                    "parent_session_id": "ml-root",
                }
            ]

        def close(self):
            seen["closed"] = True

    monkeypatch.setattr(server, "_profile_home", lambda p: profile_home if p == "mlperf" else None)
    monkeypatch.setattr(server, "_get_db", lambda: LaunchDB())
    monkeypatch.setattr("oria_core_state.SessionDB", ProfileDB)

    resp = server.handle_request(
        {
            "id": "1",
            "method": "session.list",
            "params": {"profile": "mlperf", "limit": 5},
        }
    )
    assert "result" in resp, resp
    assert resp["result"]["sessions"][0]["id"] == "ml-1"
    assert resp["result"]["sessions"][0]["stored_session_id"] == "ml-1"
    assert resp["result"]["sessions"][0]["parent_session_id"] == "ml-root"
    assert resp["result"]["sessions"][0]["profile"] == "mlperf"
    assert seen.get("profile") is True
    assert seen.get("launch") is None
    assert str(seen.get("db_path")).endswith("state.db")
    assert seen.get("closed") is True


def test_session_activate_returns_inflight_stream_before_completion(monkeypatch):
    """Switching into a still-running live session must hydrate partial output.

    The committed session history is only updated after run_conversation returns,
    so session.activate needs an explicit in-flight payload sourced from the
    backend stream callback.
    """
    started = threading.Event()
    release = threading.Event()
    done = threading.Event()

    class _Agent:
        model = "model-live"

        def run_conversation(self, prompt, conversation_history=None, stream_callback=None, **_kwargs):
            assert prompt == "write a long answer"
            assert conversation_history == []
            stream_callback("partial ")
            stream_callback("answer")
            started.set()
            assert release.wait(2), "test timed out waiting to finish fake model turn"
            return {
                "final_response": "partial answer complete",
                "messages": [
                    {"role": "user", "content": "write a long answer"},
                    {"role": "assistant", "content": "partial answer complete"},
                ],
            }

    server._sessions["sid-live"] = _session(agent=_Agent())
    monkeypatch.setattr(server, "make_stream_renderer", lambda cols: None)
    monkeypatch.setattr(server, "render_message", lambda raw, cols: None)
    monkeypatch.setattr(server, "_get_db", lambda: None)
    monkeypatch.setattr(
        server, "_session_info", lambda agent, _session=None: {"model": agent.model}
    )

    def _emit(event, sid, payload=None):
        if event == "message.complete":
            done.set()

    monkeypatch.setattr(server, "_emit", _emit)

    try:
        submit = server.handle_request(
            {
                "id": "submit",
                "method": "prompt.submit",
                "params": {"session_id": "sid-live", "text": "write a long answer"},
            }
        )
        assert submit["result"]["status"] == "streaming"
        assert started.wait(2), "fake model did not stream before activation"

        resp = server.handle_request(
            {
                "id": "activate",
                "method": "session.activate",
                "params": {"session_id": "sid-live"},
            }
        )

        inflight = resp["result"].get("inflight")
        assert inflight == {
            "assistant": "partial answer",
            "streaming": True,
            "user": "write a long answer",
        }
        turn_started_at = resp["result"]["turn_started_at"]
        assert turn_started_at == server._sessions["sid-live"]["inflight_turn"]["started_at"]
        assert turn_started_at > 0
        assert resp["result"]["messages"] == []

        release.set()
        assert done.wait(2), "fake model turn did not complete"
        completed = server.handle_request(
            {
                "id": "activate-done",
                "method": "session.activate",
                "params": {"session_id": "sid-live"},
            }
        )
        assert completed["result"].get("inflight") is None
        assert completed["result"]["turn_started_at"] is None
        assert completed["result"]["messages"] == [
            {"role": "user", "text": "write a long answer"},
            {"role": "assistant", "text": "partial answer complete"},
        ]
    finally:
        release.set()
        done.wait(2)
        server._sessions.pop("sid-live", None)


def test_session_activate_returns_prompt_queued_during_busy_turn(monkeypatch):
    """A full client restart must recover an accepted next-turn prompt.

    Busy prompts are intentionally not durable until they drain. Their only
    authoritative copy is ``queued_prompt``, so the live projection must expose
    that copy without leaking the transport object.
    """
    monkeypatch.setattr(server, "_load_busy_input_mode", lambda: "queue")
    monkeypatch.setattr(
        server, "_session_info", lambda agent, _session=None: {"model": agent.model}
    )
    agent = types.SimpleNamespace(model="model-live")
    session = _session(
        agent=agent,
        running=True,
        inflight_turn={
            "assistant": "partial answer",
            "streaming": True,
            "user": "current prompt",
        },
    )
    server._sessions["sid-live"] = session
    try:
        queued = server._handle_busy_submit(
            "submit", "sid-live", session, "newest prompt", object()
        )
        assert queued["result"]["status"] == "queued"

        activated = server.handle_request(
            {
                "id": "activate",
                "method": "session.activate",
                "params": {"session_id": "sid-live"},
            }
        )

        assert activated["result"]["queued"] == {"user": "newest prompt"}
        assert "transport" not in activated["result"]["queued"]
    finally:
        server._sessions.pop("sid-live", None)


def test_session_activate_switches_live_session_without_closing_siblings(monkeypatch):
    monkeypatch.setattr(
        server, "_session_info", lambda agent, _session=None: {"model": agent.model}
    )
    server._sessions["sid-a"] = _session(
        agent=types.SimpleNamespace(model="model-a"),
        history=[{"role": "user", "content": "old"}],
        session_key="key-a",
    )
    server._sessions["sid-b"] = _session(
        agent=types.SimpleNamespace(model="model-b"),
        history=[
            {"role": "user", "content": "new prompt"},
            {"role": "assistant", "content": "new answer"},
        ],
        running=True,
        session_key="key-b",
    )
    try:
        resp = server.handle_request(
            {"id": "1", "method": "session.activate", "params": {"session_id": "sid-b"}}
        )

        assert "sid-a" in server._sessions
        assert "sid-b" in server._sessions
        assert resp["result"]["session_id"] == "sid-b"
        assert resp["result"]["session_key"] == "key-b"
        assert resp["result"]["running"] is True
        assert resp["result"]["status"] == "working"
        assert resp["result"]["info"] == {"model": "model-b"}
        assert resp["result"]["messages"] == [
            {"role": "user", "text": "new prompt"},
            {"role": "assistant", "text": "new answer"},
        ]
    finally:
        server._sessions.pop("sid-a", None)
        server._sessions.pop("sid-b", None)


def test_session_activate_can_omit_duplicate_desktop_transcript(monkeypatch):
    monkeypatch.setattr(
        server, "_session_info", lambda agent, _session=None: {"model": agent.model}
    )
    server._sessions["sid-large"] = _session(
        agent=types.SimpleNamespace(model="model-large"),
        history=[
            {"role": "user", "content": "large prompt"},
            {"role": "assistant", "content": "large answer"},
        ],
        session_key="key-large",
    )
    try:
        resp = server.handle_request(
            {
                "id": "1",
                "method": "session.activate",
                "params": {"session_id": "sid-large", "omit_messages": True},
            }
        )

        assert resp["result"]["messages"] == []
        assert resp["result"]["message_count"] == 2
        assert resp["result"]["messages_omitted"] is True
        assert resp["result"]["session_key"] == "key-large"
    finally:
        server._sessions.pop("sid-large", None)


def test_persist_model_switch_preserves_sibling_model_keys(tmp_path, monkeypatch):
    """A global TUI transaction preserves unrelated ``model`` keys."""
    import types
    import oria_core_yaml as yaml

    _patch_model_runtime_transaction(monkeypatch)
    cfg_path = tmp_path / "config.yaml"
    cfg_path.write_text(
        "model:\n"
        "  default: old-model\n"
        "  provider: openai\n"
        "  model_slots:\n"
        "    fast: gpt-5-mini\n"
        "  model_fallback:\n"
        "    - claude-haiku\n"
        "agent:\n"
        "  system_prompt: keepme\n"
    )
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.setattr(server, "_oria_core_home", tmp_path)

    result = types.SimpleNamespace(
        success=True,
        new_model="new-model",
        target_provider="anthropic",
        api_key="secret",
        base_url="",
        api_mode="anthropic_messages",
        warning_message="",
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
    )
    # The native API rejects unowned writes; a lazy session provides exact
    # profile authority without installing a live runtime.
    before = cfg_path.read_bytes()
    rejected = server.handle_request({"id": "unowned", "method": "config.set", "params": {
        "key": "model", "value": "new-model --provider anthropic --global"}})
    assert rejected["error"]["code"] == 4001
    assert cfg_path.read_bytes() == before
    lazy = _session(profile_home=str(tmp_path))
    lazy["agent"] = None
    server._sessions["global-sid"] = lazy
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: pytest.fail("global config-only switch built an Agent"))

    response = server.handle_request(
        {
            "id": "persist",
            "method": "config.set",
            "params": {
                "session_id": "global-sid",
                "key": "model",
                "value": "new-model --provider anthropic --global",
            },
        }
    )
    assert response["result"]["scope"] == "global"
    assert lazy["agent"] is None
    assert lazy.get("model_override") is None
    saved = yaml.safe_load(cfg_path.read_text())

    # The switched fields updated...
    assert saved["model"]["default"] == "new-model"
    assert saved["model"]["provider"] == "anthropic"
    # ...and the sibling keys SURVIVED (the bug was that they got wiped).
    assert saved["model"]["model_slots"] == {"fast": "gpt-5-mini"}
    assert saved["model"]["model_fallback"] == ["claude-haiku"]
    assert saved["agent"]["system_prompt"] == "keepme"


def test_persist_model_switch_clears_stale_base_url(tmp_path, monkeypatch):
    """A global TUI transaction clears a displaced custom base URL."""
    import types
    import oria_core_yaml as yaml

    _patch_model_runtime_transaction(monkeypatch)
    cfg_path = tmp_path / "config.yaml"
    cfg_path.write_text(
        "model:\n"
        "  default: local-model\n"
        "  provider: custom:mylocal\n"
        "  base_url: http://localhost:1234/v1\n"
    )
    monkeypatch.setenv("ORIA_CORE_HOME", str(tmp_path))
    monkeypatch.setattr(server, "_oria_core_home", tmp_path)

    # Switch to a native provider with no base_url.
    result = types.SimpleNamespace(
        success=True,
        new_model="claude-haiku",
        target_provider="anthropic",
        api_key="secret",
        base_url="",
        api_mode="",
        warning_message="",
    )
    monkeypatch.setattr(
        "oria_core_cli.model_switch.switch_model", lambda **_kwargs: result
    )
    # The native API rejects unowned writes; a lazy session provides exact
    # profile authority without installing a live runtime.
    before = cfg_path.read_bytes()
    rejected = server.handle_request({"id": "unowned", "method": "config.set", "params": {
        "key": "model", "value": "claude-haiku --provider anthropic --global"}})
    assert rejected["error"]["code"] == 4001
    assert cfg_path.read_bytes() == before
    lazy = _session(profile_home=str(tmp_path))
    lazy["agent"] = None
    server._sessions["global-sid"] = lazy
    monkeypatch.setattr(server, "_start_agent_build", lambda *a, **kw: pytest.fail("global config-only switch built an Agent"))

    response = server.handle_request(
        {
            "id": "clear-base-url",
            "method": "config.set",
            "params": {
                "session_id": "global-sid",
                "key": "model",
                "value": "claude-haiku --provider anthropic --global",
            },
        }
    )
    assert response["result"]["scope"] == "global"
    assert lazy["agent"] is None
    assert lazy.get("model_override") is None
    saved = yaml.safe_load(cfg_path.read_text())

    assert saved["model"]["default"] == "claude-haiku"
    assert saved["model"]["provider"] == "anthropic"
    # Stale custom base_url must be cleared (null coalesces to absent on read).
    assert not saved["model"].get("base_url"), saved["model"].get("base_url")
    assert saved["model"].get("api_mode") is None


def test_fallback_session_info_reports_session_cwd_not_launch_dir(monkeypatch):
    """A lazily-resumed session must report ITS workspace, not the gateway's.

    ``_fallback_session_info`` used ``_default_session_cwd()`` — the directory the
    gateway process happened to start in — so the desktop Files pane painted the
    wrong project for any session resumed without a built agent (#71254).
    """
    monkeypatch.setattr(server, "_default_session_cwd", lambda: "/gateway/launch/dir")
    monkeypatch.setattr(server.git_probe, "branch", lambda cwd: "bb/feature")
    monkeypatch.setattr(
        server, "_project_info_for_cwd", lambda cwd, _projects_db_path=None: None
    )
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")

    info = server._fallback_session_info({"cwd": "/projects/session-own-repo"})

    assert info["cwd"] == "/projects/session-own-repo"
    assert info["branch"] == "bb/feature"


def test_fallback_session_info_always_emits_branch(monkeypatch):
    """``branch`` is always present so a client can CLEAR a stale label.

    Omitting the key left the desktop showing the previous conversation's branch
    after switching into a non-git session.
    """
    monkeypatch.setattr(server, "_default_session_cwd", lambda: "/gateway/launch/dir")
    monkeypatch.setattr(server.git_probe, "branch", lambda cwd: "")
    monkeypatch.setattr(
        server, "_project_info_for_cwd", lambda cwd, _projects_db_path=None: None
    )
    monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")

    info = server._fallback_session_info({"cwd": "/plain/folder"})

    assert "branch" in info
    assert info["branch"] == ""


@pytest.mark.parametrize(
    ("workspace_kind", "project_id", "output_directory", "public_cwd"),
    [
        ("projectless", None, "outputs", None),
        ("project", "p_branch", None, "workspace"),
    ],
)
def test_session_branch_keeps_reasoning_fields(
    monkeypatch, tmp_path, workspace_kind, project_id, output_directory, public_cwd
):
    """session.branch copies the live transcript with its reasoning fields.

    Same drop as the seed path: the copy loop wrote only role/content, so the
    new session row replayed without the reasoning context the parent had.
    """
    from oria_core_state import SessionDB

    db = SessionDB(db_path=tmp_path / "state.db")
    server._sessions["sid"] = _session(
        history=_branch_history(), workspace_kind=workspace_kind, project_id=project_id,
        projectless_output_directory=(str(tmp_path / output_directory) if output_directory else None),
        _explicit_workspace_identity=True,
    )
    emitted = []
    resolved_project_ids = []
    try:
        # A branch inherits the parent's durable scope instead of deriving it
        # again from the inherited physical cwd.
        db.create_session(
            "session-key",
            source="tui",
            cwd=str(tmp_path),
            workspace_kind=workspace_kind,
            project_id=project_id,
            projectless_output_directory=(
                str(tmp_path / output_directory) if output_directory else None
            ),
        )
        monkeypatch.setattr(server, "_get_db", lambda: db)
        monkeypatch.setattr(server, "_new_session_key", lambda: "branch-key")
        monkeypatch.setattr(server, "_start_agent_build", lambda sid, session: None)
        monkeypatch.setattr(server, "_wait_agent", lambda session, rid: None)
        monkeypatch.setattr(
            server, "_claim_active_session_slot", lambda *args, **kwargs: (None, None)
        )
        monkeypatch.setattr(server, "_resolve_model", lambda: "test-model")
        monkeypatch.setattr(server, "_session_cwd", lambda session: str(tmp_path))

        def project_info_for_id(value, _projects_db_path=None):
            resolved_project_ids.append(value)
            return {"id": value, "name": "Stored project", "slug": "stored-project"}

        monkeypatch.setattr(server, "_project_info_for_id", project_info_for_id)
        if workspace_kind == "projectless":
            monkeypatch.setattr(
                server,
                "_project_info_for_cwd",
                lambda _cwd, _projects_db_path=None: (_ for _ in ()).throw(
                    AssertionError("projectless event inferred a project from private cwd")
                ),
            )
        monkeypatch.setattr(
            server,
            "_make_agent",
            lambda *args, **kwargs: types.SimpleNamespace(
                model="test-model", provider="test-provider", tools=[]
            ),
        )
        monkeypatch.setattr(server, "_register_session_cwd", lambda *args: None)
        monkeypatch.setattr(server, "_register_approval_notifiers", lambda *args: None)
        monkeypatch.setattr(server, "_wire_callbacks", lambda *args: None)
        monkeypatch.setattr(server, "_start_notification_poller", lambda *args: None)
        monkeypatch.setattr(server, "_notify_session_boundary", lambda *args: None)
        monkeypatch.setattr(server, "_schedule_mcp_late_refresh", lambda *args: None)
        monkeypatch.setattr(server, "_probe_credentials", lambda *args: None)
        monkeypatch.setattr(server, "_emit", lambda *args: emitted.append(args))

        resp = server.handle_request(
            {"id": "1", "method": "session.branch", "params": {"session_id": "sid"}}
        )

        assert resp.get("result"), f"got error: {resp.get('error')}"
        assistant = _branched_assistant(db, "branch-key")
        assert assistant["reasoning"] == BRANCH_REASONING
        assert assistant["reasoning_content"] == BRANCH_REASONING_CONTENT
        assert assistant["reasoning_details"] == BRANCH_REASONING_DETAILS
        assert assistant["codex_reasoning_items"] == BRANCH_CODEX_REASONING_ITEMS
        assert assistant["codex_message_items"] == BRANCH_CODEX_MESSAGE_ITEMS
        marker = _branched_marker(db, "branch-key")
        assert marker is not None, (
            "session.branch dropped display_kind: the marker re-entered the "
            "truncate ordinal address space as a phantom user turn (#82756)"
        )
        assert resp["result"]["workspace_kind"] == workspace_kind
        assert resp["result"]["project_id"] == project_id
        assert resp["result"]["cwd"] == (
            str(tmp_path) if public_cwd is not None else None
        )
        branched = db.get_session("branch-key")
        assert branched["workspace_kind"] == workspace_kind
        assert branched["project_id"] == project_id
        assert branched["cwd"] == str(tmp_path)
        assert branched["projectless_output_directory"] == (
            str(tmp_path / output_directory) if output_directory else None
        )
        info_event = next(
            event
            for event in emitted
            if event[0] == "session.info" and event[1] != "sid"
        )
        assert info_event[2]["project"] == (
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
        server._sessions.pop("sid", None)
        for live_sid, live in list(server._sessions.items()):
            if live.get("session_key") == "branch-key":
                server._sessions.pop(live_sid, None)
        db.close()



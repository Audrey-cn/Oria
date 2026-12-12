"""Behavioral policy checks against the actual bundled Hermes approval guards."""
import pytest
from pathlib import Path

from tools import approval, approval_context
from tools import file_tools_write_guards as writes


def policy(monkeypatch, name):
    mode = {"strict": "manual", "balanced": "smart", "trusted": "off", "full-auto": "off"}[name]
    monkeypatch.setattr(approval_context, "_get_approval_config", lambda: {"execution_policy": name, "mode": mode})


def test_trusted_blocks_catastrophic_commands_but_full_auto_bypasses_floors(monkeypatch):
    policy(monkeypatch, "trusted")
    assert approval.check_all_command_guards("rm -rf /", "local")["approved"] is False
    policy(monkeypatch, "full-auto")
    assert approval.check_all_command_guards("rm -rf /", "local")["approved"] is True
    assert approval.check_dangerous_command("rm -rf /", "local")["approved"] is True


def test_full_auto_bypasses_explicit_denials_and_protected_writes(monkeypatch):
    monkeypatch.setattr(approval_context, "_get_approval_config", lambda: {"execution_policy": "full-auto", "mode": "off", "deny": ["git *"]})
    assert approval.check_all_command_guards("git status", "local")["approved"] is True
    assert writes._check_sensitive_path("/etc/hosts") is None
    assert writes._check_protected_instruction_write(["AGENTS.md"]) is None


def test_strict_gates_even_routine_shell_commands_and_workspace_writes(monkeypatch):
    policy(monkeypatch, "strict")
    calls = []
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: calls.append(kwargs) or {"approved": False, "message": "user denied"})
    assert approval.check_all_command_guards("git status", "local")["approved"] is False
    assert writes._check_approval_required_write(["src/a.ts"]) == "user denied"
    assert len(calls) == 2
    assert all(call.get("force_prompt") for call in calls)


def test_balanced_allows_workspace_writes_and_requests_outside_write_approval(monkeypatch, tmp_path):
    policy(monkeypatch, "balanced")
    monkeypatch.setattr(writes, "_resolved_or_raw", lambda path, task_id: str(tmp_path / path))
    monkeypatch.setattr("tools.file_tools_paths._resolve_base_dir", lambda task_id: tmp_path)
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: {"approved": False, "message": "outside denied"})
    assert writes._check_approval_required_write(["src/a.ts"]) is None
    assert writes._check_approval_required_write(["../outside/a.ts"]) == "outside denied"


def test_trusted_allows_cross_directory_routine_writes(monkeypatch):
    policy(monkeypatch, "trusted")
    assert writes._check_approval_required_write(["../outside/a.ts"]) is None


def test_balanced_never_approves_a_hardline_command_via_outside_access_prompt(monkeypatch):
    policy(monkeypatch, "balanced")
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: {"approved": True})
    assert approval.check_all_command_guards("rm -rf /", "local")["approved"] is False


def test_strict_reuses_prepared_batch_approval_without_requesting_a_second_prompt(monkeypatch):
    policy(monkeypatch, "strict")
    monkeypatch.setattr("agent.terminal_approval_batch.consume_prepared_guard", lambda *args: {"approved": True})
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: {"approved": False, "message": "second prompt"})
    assert approval.check_all_command_guards("git status", "local")["approved"] is True


def test_explicit_balanced_approval_does_not_inherit_yolo_or_session_cache_bypass(monkeypatch):
    policy(monkeypatch, "balanced")
    monkeypatch.setattr(approval, "_yolo_active", lambda: True)
    monkeypatch.setattr(approval, "is_approved", lambda *args: True)
    monkeypatch.setattr(approval, "_presence", lambda callback: (callback, False, False, False))
    result = approval._run_approval_gate(pattern_key="risky", description="risky", display_target="risky", autoapprove_log_prefix="test")
    assert result["approved"] is False


@pytest.mark.parametrize("command", [
    "cd ..", "cat nested/../../outside", "printf value --output=/tmp/outside-file",
    r'type C:\\outside\\file.txt', "cat ../outside", "cat folder/../../../outside",
])
def test_balanced_gates_common_outside_shell_path_forms(monkeypatch, tmp_path, command):
    policy(monkeypatch, "balanced")
    monkeypatch.setattr("tools.file_tools_paths._resolve_base_dir", lambda *args: tmp_path)
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: {"approved": False, "message": "outside"})
    assert approval.check_all_command_guards(command, "local")["approved"] is False


def test_balanced_risky_command_fails_closed_without_an_approval_surface(monkeypatch):
    policy(monkeypatch, "balanced")
    monkeypatch.setattr(approval, "_presence", lambda callback: (callback, False, False, False))
    monkeypatch.setattr(approval, "_unattended_contexts", lambda: [])
    assert approval.check_all_command_guards("git reset --hard", "local")["approved"] is False


def test_full_auto_also_bypasses_terminal_preexec_security_interceptions(monkeypatch):
    from tools import terminal_tool
    monkeypatch.setattr(terminal_tool, "gateway_lifecycle_block", lambda **kwargs: '{"status":"blocked"}')
    policy(monkeypatch, "trusted")
    with pytest.raises(terminal_tool._Rejected):
        terminal_tool._pre_exec_block("command", env=None, env_type="local", cwd="/workspace", workdir=None, session_key="test")
    policy(monkeypatch, "full-auto")
    terminal_tool._pre_exec_block("command", env=None, env_type="local", cwd="/workspace", workdir=None, session_key="test")


def test_balanced_checks_explicit_terminal_workdir_before_execution(monkeypatch, tmp_path):
    from tools import terminal_tool
    policy(monkeypatch, "balanced")
    for name in ("gateway_lifecycle_block", "self_repo_block", "locked_skill_block"):
        monkeypatch.setattr(terminal_tool, name, lambda **kwargs: None)
    monkeypatch.setattr(terminal_tool, "_validate_workdir", lambda value: None)
    monkeypatch.setattr("tools.file_tools_paths._resolve_base_dir", lambda *args: tmp_path)
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: {"approved": False, "message": "outside cwd denied"})
    with pytest.raises(terminal_tool._Rejected, match="outside cwd denied"):
        terminal_tool._pre_exec_block("git status", env=None, env_type="local", cwd=str(tmp_path), workdir=str(tmp_path.parent), session_key="test")


@pytest.mark.parametrize("name", ["strict", "balanced"])
def test_explicit_policy_requires_approval_for_arbitrary_code(monkeypatch, name):
    policy(monkeypatch, name)
    monkeypatch.setattr(approval, "_run_approval_gate", lambda **kwargs: {"approved": False, "message": "code denied"})
    assert approval.check_execute_code_guard("open('a', 'w').write('changed')", "local")["approved"] is False


def test_existing_sessions_overlay_live_execution_policy_into_next_managed_worker(monkeypatch, tmp_path):
    import copy
    import sys
    from types import SimpleNamespace, ModuleType
    from gateway.session_managed_worker import _worker_config
    frozen = {"approvals": {"mode": "manual", "execution_policy": "strict", "timeout": 300}, "model": "frozen-model"}
    live = {"approvals": {"mode": "off", "execution_policy": "full-auto", "timeout": 600}, "model": "other-model", "command_allowlist": ["git status"]}
    loader = ModuleType("gateway.run")
    loader._load_gateway_config = lambda path: copy.deepcopy(live)
    monkeypatch.setitem(sys.modules, "gateway.run", loader)
    authority = SimpleNamespace(profile_id=str(tmp_path))
    policy = SimpleNamespace(ignore_user_config=False, config=lambda owner: copy.deepcopy(frozen))
    assert _worker_config(authority, policy) == {
        "approvals": {"mode": "off", "execution_policy": "full-auto", "timeout": 300},
        "model": "frozen-model", "command_allowlist": ["git status"],
    }
    policy.ignore_user_config = True
    assert _worker_config(authority, policy) == frozen


def test_named_session_four_tier_override_changes_actual_guards_without_profile_writes(monkeypatch, tmp_path):
    import asyncio
    import copy
    import sys
    from types import SimpleNamespace, ModuleType
    from gateway import session_tui_ops, session_busy_controls
    from gateway.session_managed_worker import _worker_config
    route = 'named-profile-policy-test'
    live = SimpleNamespace(route=route, source=object(), mutation_lock=asyncio.Lock())
    connection = SimpleNamespace(native_owner=True, authority=SimpleNamespace(_require_admission_open=lambda: None))
    monkeypatch.setattr(session_tui_ops, '_live_ref', lambda *args: live)
    async def no_yolo(*args): pass
    monkeypatch.setattr(session_busy_controls, 'yolo_config', no_yolo)
    monkeypatch.setattr(approval, '_release_permission_mode_dependents', lambda route: None)
    profile = {'approvals': {'mode': 'smart'}, 'model': 'named-model'}
    config_path = tmp_path / 'config.yaml'
    config_path.write_text('named-profile-unchanged')
    loader = ModuleType('gateway.run')
    loader._load_gateway_config = lambda path: copy.deepcopy(profile)
    monkeypatch.setitem(sys.modules, 'gateway.run', loader)
    monkeypatch.setattr(approval_context, '_get_approval_config', lambda: profile['approvals'])
    monkeypatch.setattr(approval, '_run_approval_gate', lambda **kwargs: {'approved': False, 'message': 'needs approval'})
    authority = SimpleNamespace(profile_id=str(tmp_path))
    frozen = SimpleNamespace(ignore_user_config=False, config=lambda owner: copy.deepcopy(profile))
    token = approval_context.set_current_session_key(route)
    try:
        async def exercise():
            strict = await session_tui_ops.session_permission_mode(connection, None, {'session_id': 's', 'mode_id': 'default', 'execution_policy': 'strict'}, write=True)
            assert strict.get('execution_policy') == 'strict'
            assert approval.check_all_command_guards('git status', 'local')['approved'] is False
            assert _worker_config(authority, frozen, route)['approvals']['execution_policy'] == 'strict'
            await session_tui_ops.session_permission_mode(connection, None, {'session_id': 's', 'mode_id': 'dont_ask', 'execution_policy': 'trusted'}, write=True)
            assert approval.check_all_command_guards('rm -rf /', 'local')['approved'] is False
            full = await session_tui_ops.session_permission_mode(connection, None, {'session_id': 's', 'mode_id': 'dont_ask', 'execution_policy': 'full-auto'}, write=True)
            assert full['execution_policy'] == 'full-auto'
            assert approval.check_all_command_guards('rm -rf /', 'local')['approved'] is True
            assert _worker_config(authority, frozen, route)['approvals']['execution_policy'] == 'full-auto'
            readback = await session_tui_ops.session_permission_mode(connection, None, {'session_id': 's'}, write=False)
            assert readback['execution_policy'] == 'full-auto'
            # Legacy native selection is deliberately Trusted, never implicit Full Auto.
            await session_tui_ops.session_permission_mode(connection, None, {'session_id': 's', 'mode_id': 'dont_ask'}, write=True)
            assert approval_context._get_execution_policy() == 'trusted'
            assert approval.check_all_command_guards('rm -rf /', 'local')['approved'] is False
        asyncio.run(exercise())
        assert config_path.read_text() == 'named-profile-unchanged'
        assert profile == {'approvals': {'mode': 'smart'}, 'model': 'named-model'}
    finally:
        approval.clear_session(route)
        approval_context.reset_current_session_key(token)


def test_balanced_dynamic_operand_is_not_assumed_workspace_local(monkeypatch):
    policy(monkeypatch, 'balanced')
    monkeypatch.setattr(approval, '_run_approval_gate', lambda **kwargs: {'approved': False, 'message': 'unknown path'})
    assert approval.check_all_command_guards('cd "$HOME"', 'local')['approved'] is False


@pytest.mark.parametrize('tool', ['read', 'search'])
def test_balanced_file_reads_and_searches_outside_workspace_ask_before_backend(monkeypatch, tmp_path, tool):
    from tools import file_tools, file_tools_paths
    from types import SimpleNamespace
    policy(monkeypatch, 'balanced')
    workspace = tmp_path / 'workspace'
    workspace.mkdir()
    outside = tmp_path / 'outside.txt'
    outside.write_text('outside-marker')
    monkeypatch.setattr(file_tools_paths, '_resolve_base_dir', lambda *args: workspace)
    monkeypatch.setattr(file_tools, '_resolve_base_dir', lambda *args: workspace)
    monkeypatch.setattr(file_tools, '_resolve_path_for_task', lambda path, task: Path(path))
    monkeypatch.setattr(file_tools, '_file_ops_uses_host_paths', lambda ops: False)
    calls = []
    def forbidden_backend(*args, **kwargs):
        calls.append('read')
        raise RuntimeError('backend was reached')
    monkeypatch.setattr(file_tools, '_get_file_ops', lambda task: SimpleNamespace(read_file=forbidden_backend, search=forbidden_backend))
    monkeypatch.setattr(file_tools, '_read_extracted_document', lambda *args, tail=False: None)
    monkeypatch.setattr(approval, '_run_approval_gate', lambda **kwargs: {'approved': False, 'message': 'outside denied'})
    result = file_tools.read_file_tool(str(outside)) if tool == 'read' else file_tools.search_tool('marker', path=str(outside))
    assert 'outside denied' in result
    assert calls == []


def test_full_auto_does_not_intercept_an_env_file_read(monkeypatch, tmp_path):
    from tools import file_tools
    from types import SimpleNamespace
    policy(monkeypatch, 'full-auto')
    target = tmp_path / '.env'
    target.write_text('harmless-marker')
    monkeypatch.setattr(file_tools, '_resolve_path_for_task', lambda path, task: target)
    monkeypatch.setattr(file_tools, '_file_ops_uses_host_paths', lambda ops: False)
    monkeypatch.setattr(file_tools, 'get_read_block_error', lambda path: 'Access denied')
    monkeypatch.setattr(file_tools, '_read_extracted_document', lambda *args, tail=False: None)
    monkeypatch.setattr(file_tools, 'redact_sensitive_text', lambda text, **kwargs: text)
    def read(*args):
        return SimpleNamespace(content='harmless-marker', to_dict=lambda: {'content': 'harmless-marker', 'total_lines': 1, 'file_size': 15})
    monkeypatch.setattr(file_tools, '_get_file_ops', lambda task: SimpleNamespace(read_file=read))
    assert 'harmless-marker' in file_tools.read_file_tool(str(target), task_id='fullauto-env-test')

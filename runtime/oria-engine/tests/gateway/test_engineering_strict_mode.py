"""Engineering controls follow one desktop admission, including its tool workers."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from gateway.session_surface import admit_surface, restore_surface, surface_turn_scope
from oria_core_state_runtime import RuntimeStoreError
from tools import file_tools
from tools.budget_config import BudgetConfig
from tools.thread_context import propagate_context_to_thread
from tools.tool_result_storage import extract_persisted_path

STRICT = {'oria_strict_log_limit': 4000}


@pytest.fixture
def task(tmp_path, monkeypatch):
    # Run the real read/write/patch backend in the test workspace only.
    from tools.environments.local import LocalEnvironment
    from tools.file_operations import ShellFileOperations

    env = LocalEnvironment(cwd=str(tmp_path), timeout=15, persistent=False)
    ops = ShellFileOperations(env, cwd=str(tmp_path))
    monkeypatch.setattr(file_tools, '_get_file_ops', lambda task_id: ops)
    monkeypatch.setenv('ORIA_CORE_WRITE_SAFE_ROOT', str(tmp_path))
    monkeypatch.chdir(tmp_path)
    try:
        yield tmp_path.name
    finally:
        file_tools.clear_file_ops_cache(tmp_path.name)
        file_tools.clear_file_ops_cache(tmp_path.name + '-other')
        env.cleanup()


def read(path, task, **kwargs):
    return json.loads(file_tools.read_file_tool(str(path), task_id=task, **kwargs))


def patch(path, task):
    return json.loads(file_tools.patch_tool(path=str(path), old_string='before', new_string='after', task_id=task))


def test_worker_read_unlocks_only_that_task_and_turn(tmp_path, task):
    path = tmp_path / 'target.txt'
    path.write_text('before\n')
    committed = restore_surface(admit_surface(STRICT)['surface_v1'])
    with ThreadPoolExecutor(max_workers=1) as pool:
        with surface_turn_scope(committed):
            assert 'read_file' in pool.submit(propagate_context_to_thread(patch), path, task).result()['error']
            assert path.read_text() == 'before\n'
            result = pool.submit(propagate_context_to_thread(read), path, task).result()
            assert 'before' in result['content']
            assert read(path, task)['dedup'] is True
            assert 'read_file' in patch(path, task + '-other')['error']
            assert 'error' not in patch(path, task)
            assert path.read_text() == 'after\n'
        with surface_turn_scope(committed):
            # Even a valid whole-file baseline from the previous turn cannot replace a new read.
            blocked = json.loads(file_tools.write_file_tool(str(path), 'second\n', task_id=task))
            assert 'read_file' in blocked['error']
            assert path.read_text() == 'after\n'
            assert 'after' in read(path, task)['content']
            written = json.loads(file_tools.write_file_tool(str(path), 'second\n', task_id=task))
            assert 'error' not in written, written
            assert path.read_text() == 'second\n'
        # The same worker must not carry a previous turn's strict policy.
        other = tmp_path / 'ordinary.txt'
        other.write_text('before\n')
        assert 'error' not in pool.submit(patch, other, task).result()
        assert other.read_text() == 'after\n'


def test_first_read_in_each_strict_turn_returns_real_bytes_even_when_unchanged(tmp_path, task):
    path = tmp_path / 'unchanged.txt'
    path.write_text('before\n')
    for _ in range(5):
        with surface_turn_scope(STRICT):
            assert 'read_file' in patch(path, task)['error']
            result = read(path, task)
            assert 'before' in result.get('content', ''), result
            assert read(path, task)['dedup'] is True
    assert path.read_text() == 'before\n'


def test_strict_patch_checks_every_target_before_any_mutation(tmp_path, task):
    a, b, new = (tmp_path / name for name in ('a.txt', 'b.txt', 'new.txt'))
    a.write_text('before\n')
    b.write_text('before\n')
    change = (f'*** Begin Patch\n*** Update File: {a}\n@@\n-before\n+after\n'
              f'*** Update File: {b}\n@@\n-before\n+after\n*** Add File: {new}\n+added\n*** End Patch')

    def apply():
        return json.loads(file_tools.patch_tool(mode='patch', patch=change, task_id=task))

    with surface_turn_scope(STRICT):
        assert 'before' in read(a, task)['content']
        blocked = apply()
        assert 'read_file' in blocked['error'] and 'b.txt' in blocked['error']
        assert a.read_text() == b.read_text() == 'before\n'
        assert not new.exists()
        assert 'before' in read(b, task)['content']
        result = apply()
        assert 'error' not in result, result
        assert a.read_text() == b.read_text() == 'after\n'
        assert new.read_text().splitlines() == ['added']


def test_strict_failed_read_does_not_unlock_a_later_file_or_block_new_files(tmp_path, task):
    path = tmp_path / 'missing.txt'
    with surface_turn_scope(STRICT):
        assert 'error' in read(path, task)
        path.write_text('before\n')
        assert 'read_file' in patch(path, task)['error']
        assert path.read_text() == 'before\n'
        new = tmp_path / 'create.txt'
        result = json.loads(file_tools.write_file_tool(str(new), 'created\n', task_id=task))
        assert 'error' not in result, result
        assert new.read_text() == 'created\n'


def test_strict_read_does_not_weaken_partial_or_stale_overwrite_guards(tmp_path, task):
    path = tmp_path / 'shared.txt'
    path.write_text('first\nsecond\n')
    with surface_turn_scope(STRICT):
        assert read(path, task, limit=1)['truncated']
        assert 'error' in json.loads(file_tools.write_file_tool(str(path), 'partial\n', task_id=task))
        assert path.read_text() == 'first\nsecond\n'
        assert 'second' in read(path, task)['content']
        path.write_text('edited elsewhere\n')
        assert 'error' in json.loads(file_tools.write_file_tool(str(path), 'stale\n', task_id=task))
        assert path.read_text() == 'edited elsewhere\n'


def test_out_of_range_read_cannot_unlock_a_blind_patch(tmp_path, task):
    path = tmp_path / 'existing.txt'
    path.write_text('before\n')
    with surface_turn_scope(STRICT):
        assert not read(path, task, offset=50).get('content')
        assert 'read_file' in patch(path, task)['error']
        assert path.read_text() == 'before\n'


def test_complete_notebook_read_allows_an_existing_notebook_edit(tmp_path, task):
    path = tmp_path / 'example.ipynb'
    notebook = {'cells': [{'cell_type': 'code', 'source': ['before\n'], 'outputs': []}],
                'metadata': {}, 'nbformat': 4, 'nbformat_minor': 5}
    path.write_text(json.dumps(notebook))
    with surface_turn_scope(STRICT):
        assert 'read_file' in patch(path, task)['error']
        result = read(path, task)
        assert result['extracted_document'] and 'before' in result['content']
        assert 'error' not in patch(path, task)
        assert json.loads(path.read_text())['cells'][0]['source'] == ['after\n']


@pytest.mark.parametrize('fields', [
    {'oria_strict_log_limit': value} for value in (True, 0, 3999, 4001, 4000.0, '4000')
] + [{**STRICT, 'surface': 'hud'}, {**STRICT, 'surface': 'voice-live'}, {**STRICT, 'voice_turn': True}])
def test_untrusted_or_incompatible_strict_fields_rejected_at_admission_and_worker_restore(fields):
    for validate in (admit_surface, restore_surface):
        with pytest.raises(RuntimeStoreError, match='invalid_params'):
            validate(fields)


@pytest.fixture
def commit(tmp_path, monkeypatch):
    from agent import tool_executor

    # Exercise the real profile-scoped writer, including its choice of archive directory.
    monkeypatch.setenv('ORIA_CORE_HOME', str(tmp_path / 'active-profile'))
    monkeypatch.setattr(tool_executor, 'get_active_env', lambda task_id: None)
    monkeypatch.setattr(tool_executor, '_flush_session_db_after_tool_progress', lambda *args, **kwargs: True)
    agent = SimpleNamespace(
        _touch_activity=lambda message: None,
        _subdirectory_hints=SimpleNamespace(check_tool_call=lambda name, args: None),
        _tool_result_content_for_active_model=lambda name, result:
            result['text_summary'] if isinstance(result, dict) else result,
        tool_progress_callback=None,
    )

    def run(name, output, budget=BudgetConfig()):
        ref = tool_executor._ToolCallRef(name, {}, 'task', f'call-{name}', [])
        messages = []
        persisted, displayed, _ = tool_executor._commit_tool_result(
            agent, messages, ref, output, budget=budget, tool_duration=0,
            is_error=False, blocked=False, effect_disposition=None)
        assert displayed == output
        assert len(messages) == 1
        return persisted, messages[0]['content']

    return run


@pytest.mark.parametrize('name', ['terminal', 'process', 'process_manage', 'execute_code'])
def test_strict_only_spills_over_limit_logs_and_preserves_full_output(name, commit, tmp_path):
    exact = '界' * 4000
    over = exact + '尾'
    with surface_turn_scope(STRICT):
        assert commit(name, exact)[0] == exact
        preview, content = commit(name, over)
        assert len(preview) < 4000 and '尾' not in content
        assert preview in content
        saved = Path(extract_persisted_path(preview))
        assert saved.parent == tmp_path / 'active-profile' / 'cache' / 'spillover'
        assert saved.read_bytes() == over.encode()
        assert commit('read_file', over)[0] == over
        assert commit('search_files', over)[0] == over
    assert commit(name, over)[0] == over


def test_strict_never_raises_an_existing_lower_budget(commit):
    budget = BudgetConfig(tool_overrides={'terminal': 800})
    with surface_turn_scope(STRICT):
        preview, _ = commit('terminal', 'x' * 801, budget)
        assert extract_persisted_path(preview)
    assert budget.tool_overrides == {'terminal': 800}


def test_strict_also_spills_text_in_multimodal_results(commit):
    log = 'line\n' * 1000
    image = {'type': 'image_url', 'image_url': {'url': 'data:image/png;base64,AA=='}}
    result = {'_multimodal': True, 'text_summary': log, 'content': [{'type': 'text', 'text': log}, image]}
    with surface_turn_scope(STRICT):
        bounded, content = commit('execute_code', result)
    preview = bounded['content'][0]['text']
    assert log not in content and preview in content
    assert Path(extract_persisted_path(preview)).read_text() == log
    assert bounded['content'][1] == image
    assert result['content'][0]['text'] == log
